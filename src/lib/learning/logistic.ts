export interface WeightedBinarySample {
  x: number[];
  y: 1 | -1;
  weight: number;
}

export interface LogisticFitResult {
  weights: number[];
  precisionDiag: number[];
  effectiveN: number;
}

export interface ProbitPrediction {
  prob: number;
  variance: number;
  entropy: number;
}

const MAX_IRLS_ITERS = 8;
const CONVERGENCE_TOL = 1e-6;
const MIN_PRIOR_PRECISION = 1e-6;
const LOG2 = Math.LN2;

const KNN_SIGMA = 0.55;
const KNN_INV_TWO_SIGMA_SQ = 1.0 / (2.0 * KNN_SIGMA * KNN_SIGMA);
const KNN_SHRINKAGE_KAPPA0 = 2.0;

export function sigmoid(z: number): number {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1.0 / (1.0 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1.0 + ez);
}

/**
 * Numerically stable log(1 + exp(z)).
 */
function log1pExp(z: number): number {
  if (z > 30) return z;
  if (z < -30) return Math.exp(z);
  return Math.log1p(Math.exp(z));
}

/**
 * Lower-triangular Cholesky factorization H = L * L^T for a p x p SPD matrix.
 * Returns flat row-major Float64Array L, or null if matrix is not numerically SPD.
 */
function choleskyDecompose(H: Float64Array, p: number): Float64Array | null {
  const L = new Float64Array(p * p);
  for (let i = 0; i < p; i++) {
    const rowI = i * p;
    for (let j = 0; j <= i; j++) {
      const rowJ = j * p;
      let sum = H[rowI + j];
      for (let k = 0; k < j; k++) {
        sum -= L[rowI + k] * L[rowJ + k];
      }
      if (i === j) {
        if (!(sum > 1e-12)) {
          return null;
        }
        L[rowI + i] = Math.sqrt(sum);
      } else {
        L[rowI + j] = sum / L[rowJ + j];
      }
    }
  }
  return L;
}

/**
 * Solve (L * L^T) * x = rhs using lower-triangular Cholesky factor L.
 */
function choleskySolve(L: Float64Array, rhs: Float64Array, p: number): Float64Array {
  const y = new Float64Array(p);
  for (let i = 0; i < p; i++) {
    const rowI = i * p;
    let sum = rhs[i];
    for (let k = 0; k < i; k++) {
      sum -= L[rowI + k] * y[k];
    }
    y[i] = sum / L[rowI + i];
  }

  const x = new Float64Array(p);
  for (let i = p - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < p; k++) {
      sum -= L[k * p + i] * x[k];
    }
    x[i] = sum / L[i * p + i];
  }
  return x;
}

/**
 * Compute exact marginal posterior precision 1 / (H^{-1})_{jj} from L where H = L * L^T.
 * Since H^{-1} = L^{-T} L^{-1}, (H^{-1})_{jj} = || L^{-1} e_j ||_2^2.
 */
function computeMarginalPrecisionFromCholesky(
  L: Float64Array,
  p: number,
  floorPrecision: Float64Array,
): number[] {
  const precisionDiag = new Array<number>(p);
  const col = new Float64Array(p);

  for (let j = 0; j < p; j++) {
    col.fill(0);
    col[j] = 1.0 / L[j * p + j];
    let normSq = col[j] * col[j];
    for (let i = j + 1; i < p; i++) {
      const rowI = i * p;
      let sum = 0.0;
      for (let k = j; k < i; k++) {
        sum -= L[rowI + k] * col[k];
      }
      const val = sum / L[rowI + i];
      col[i] = val;
      normSq += val * val;
    }
    const prec = normSq > 1e-12 ? 1.0 / normSq : floorPrecision[j];
    precisionDiag[j] = Math.max(floorPrecision[j], Number.isFinite(prec) ? prec : floorPrecision[j]);
  }
  return precisionDiag;
}

function evalLogPosteriorObjective(
  weights: Float64Array,
  X: Float64Array,
  Y: Int8Array,
  W: Float64Array,
  w0: Float64Array,
  q0: Float64Array,
  n: number,
  p: number,
): number {
  let loss = 0.0;
  for (let i = 0; i < n; i++) {
    const rowOff = i * p;
    let z = 0.0;
    for (let j = 0; j < p; j++) {
      z += weights[j] * X[rowOff + j];
    }
    loss += W[i] * log1pExp(-Y[i] * z);
  }
  let reg = 0.0;
  for (let j = 0; j < p; j++) {
    const diff = weights[j] - w0[j];
    reg += q0[j] * diff * diff;
  }
  return loss + 0.5 * reg;
}

/**
 * Fit L2-regularized Bayesian Logistic Regression (Laplace MAP) via exact damped
 * Newton-Raphson (IRLS) with Cholesky decomposition on the (d+1)x(d+1) SPD Hessian
 * H = X^T W X + diag(q0).
 *
 * Dimension handling:
 * - Let p = priorWeights.length.
 * - If a sample's x has length p - 1, a trailing bias entry `1.0` is appended.
 * - If a sample's x has length p, it is used directly (allowing bias-free pairwise
 *   difference vectors `[...diff, 0]` alongside pointwise `[...x, 1]` samples).
 * - If samples is empty (or total positive weight is 0), returns exact priorWeights
 *   and priorPrecision with effectiveN = 0.
 */
export function fitBayesianLogisticIRLS(
  samples: WeightedBinarySample[],
  priorWeights: number[],
  priorPrecision: number[],
): LogisticFitResult {
  const p = priorWeights.length;
  const w0 = new Float64Array(p);
  const q0 = new Float64Array(p);
  for (let j = 0; j < p; j++) {
    w0[j] = Number.isFinite(priorWeights[j]) ? priorWeights[j] : 0;
    const rawQ = j < priorPrecision.length && Number.isFinite(priorPrecision[j])
      ? priorPrecision[j]
      : 1.0;
    q0[j] = Math.max(MIN_PRIOR_PRECISION, rawQ);
  }

  if (p === 0 || !Array.isArray(samples) || samples.length === 0) {
    return {
      weights: Array.from(w0),
      precisionDiag: Array.from(q0),
      effectiveN: 0,
    };
  }

  // Pack valid samples into contiguous typed arrays for cache-friendly IRLS loops
  const validIndices: number[] = [];
  let effectiveN = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s || !Array.isArray(s.x)) continue;
    if (s.x.length !== p && s.x.length !== p - 1) continue;
    if (!(s.weight > 0) || !Number.isFinite(s.weight)) continue;
    if (s.y !== 1 && s.y !== -1) continue;
    validIndices.push(i);
    effectiveN += s.weight;
  }

  const n = validIndices.length;
  if (n === 0 || effectiveN <= 0) {
    return {
      weights: Array.from(w0),
      precisionDiag: Array.from(q0),
      effectiveN: 0,
    };
  }

  const X = new Float64Array(n * p);
  const Y = new Int8Array(n);
  const W = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const s = samples[validIndices[i]];
    const rowOff = i * p;
    const len = s.x.length;
    for (let j = 0; j < len; j++) {
      const v = s.x[j];
      X[rowOff + j] = Number.isFinite(v) ? v : 0;
    }
    if (len === p - 1) {
      X[rowOff + p - 1] = 1.0;
    }
    Y[i] = s.y;
    W[i] = s.weight;
  }

  const w = new Float64Array(w0);
  const wTrial = new Float64Array(p);
  const grad = new Float64Array(p);
  const negGrad = new Float64Array(p);
  const H = new Float64Array(p * p);

  let currentObj = evalLogPosteriorObjective(w, X, Y, W, w0, q0, n, p);
  let lastCholesky: Float64Array | null = null;
  let weightsChangedSinceHessian = true;

  for (let iter = 0; iter < MAX_IRLS_ITERS; iter++) {
    grad.fill(0);
    H.fill(0);

    for (let j = 0; j < p; j++) {
      grad[j] = q0[j] * (w[j] - w0[j]);
      H[j * p + j] = q0[j];
    }

    for (let i = 0; i < n; i++) {
      const rowOff = i * p;
      let z = 0.0;
      for (let j = 0; j < p; j++) {
        z += w[j] * X[rowOff + j];
      }
      const prob = sigmoid(z);
      const t = Y[i] === 1 ? 1.0 : 0.0;
      const wi = W[i];
      const err = wi * (prob - t);
      const hessW = wi * Math.max(prob * (1.0 - prob), 1e-9);

      for (let j = 0; j < p; j++) {
        const xj = X[rowOff + j];
        if (xj === 0) continue;
        grad[j] += err * xj;
        const hRow = j * p;
        const hx = hessW * xj;
        for (let k = j; k < p; k++) {
          H[hRow + k] += hx * X[rowOff + k];
        }
      }
    }

    // Symmetrize lower triangle
    for (let j = 0; j < p; j++) {
      for (let k = j + 1; k < p; k++) {
        H[k * p + j] = H[j * p + k];
      }
      negGrad[j] = -grad[j];
    }

    let L = choleskyDecompose(H, p);
    if (!L) {
      // Defensive diagonal ridge if severe ill-conditioning occurs
      let ridge = 1e-4;
      for (let attempt = 0; attempt < 5 && !L; attempt++) {
        for (let j = 0; j < p; j++) {
          H[j * p + j] += ridge;
        }
        L = choleskyDecompose(H, p);
        ridge *= 10;
      }
      if (!L) break;
    }
    lastCholesky = L;
    weightsChangedSinceHessian = false;

    const delta = choleskySolve(L, negGrad, p);

    let gDotDelta = 0.0;
    let maxAbsDelta = 0.0;
    for (let j = 0; j < p; j++) {
      gDotDelta += grad[j] * delta[j];
      const ad = Math.abs(delta[j]);
      if (ad > maxAbsDelta) maxAbsDelta = ad;
    }

    if (maxAbsDelta < CONVERGENCE_TOL) {
      break;
    }

    // Damped Armijo backtracking line search
    let alpha = 1.0;
    let accepted = false;
    for (let ls = 0; ls < 10; ls++) {
      for (let j = 0; j < p; j++) {
        wTrial[j] = w[j] + alpha * delta[j];
      }
      const trialObj = evalLogPosteriorObjective(wTrial, X, Y, W, w0, q0, n, p);
      if (trialObj <= currentObj + 1e-4 * alpha * gDotDelta || trialObj <= currentObj) {
        w.set(wTrial);
        currentObj = trialObj;
        accepted = true;
        weightsChangedSinceHessian = true;
        break;
      }
      alpha *= 0.5;
    }

    if (!accepted || alpha * maxAbsDelta < CONVERGENCE_TOL) {
      break;
    }
  }

  let finalL = lastCholesky;
  if (weightsChangedSinceHessian || !finalL) {
    // Recompute final Hessian at converged MAP weights for exact Laplace precision
    H.fill(0);
    for (let j = 0; j < p; j++) {
      H[j * p + j] = q0[j];
    }
    for (let i = 0; i < n; i++) {
      const rowOff = i * p;
      let z = 0.0;
      for (let j = 0; j < p; j++) {
        z += w[j] * X[rowOff + j];
      }
      const prob = sigmoid(z);
      const hessW = W[i] * Math.max(prob * (1.0 - prob), 1e-9);
      for (let j = 0; j < p; j++) {
        const xj = X[rowOff + j];
        if (xj === 0) continue;
        const hRow = j * p;
        const hx = hessW * xj;
        for (let k = j; k < p; k++) {
          H[hRow + k] += hx * X[rowOff + k];
        }
      }
    }
    for (let j = 0; j < p; j++) {
      for (let k = j + 1; k < p; k++) {
        H[k * p + j] = H[j * p + k];
      }
    }
    finalL = choleskyDecompose(H, p) ?? lastCholesky;
  }

  const precisionDiag = finalL
    ? computeMarginalPrecisionFromCholesky(finalL, p, q0)
    : Array.from(q0, (v, j) => Math.max(v, H[j * p + j]));

  return {
    weights: Array.from(w),
    precisionDiag,
    effectiveN: Math.round(effectiveN * 1000) / 1000,
  };
}

/**
 * MacKay Probit Laplace approximation for Bayesian logistic predictive probability,
 * logit predictive variance, and normalized binary Shannon entropy in [0, 1].
 */
export function predictProbitCalibrated(
  x: number[],
  weights: number[],
  precisionDiag: number[],
): ProbitPrediction {
  const p = weights.length;
  if (p === 0) {
    return { prob: 0.5, variance: 0, entropy: 1.0 };
  }

  const augmentBias = x.length === p - 1;
  const len = augmentBias ? p : Math.min(x.length, p);

  let mu = 0.0;
  let variance = 0.0;

  for (let j = 0; j < len; j++) {
    const xj = augmentBias && j === p - 1 ? 1.0 : Number.isFinite(x[j]) ? x[j] : 0;
    const wj = Number.isFinite(weights[j]) ? weights[j] : 0;
    const qj =
      j < precisionDiag.length && Number.isFinite(precisionDiag[j])
        ? Math.max(MIN_PRIOR_PRECISION, precisionDiag[j])
        : 1.0;
    mu += wj * xj;
    variance += (xj * xj) / qj;
  }

  const kappa = 1.0 / Math.sqrt(1.0 + (Math.PI / 8.0) * Math.max(0, variance));
  const prob = sigmoid(kappa * mu);

  const pClamped = Math.min(1 - 1e-9, Math.max(1e-9, prob));
  const entropy = -(
    pClamped * Math.log(pClamped) +
    (1.0 - pClamped) * Math.log(1.0 - pClamped)
  ) / LOG2;

  return {
    prob,
    variance,
    entropy: Math.min(1.0, Math.max(0.0, entropy)),
  };
}

/**
 * Multimodal RBF Kernel Nearest-Neighbor taste score with shrinkage toward 0.
 * Uses bandwidth sigma = 0.55 and prior shrinkage kappa0 = 2.0, returning (-1, 1).
 */
export function computeRbfKnnScore(
  u: number[],
  pos: Array<{ u: number[]; w: number }>,
  neg: Array<{ u: number[]; w: number }>,
): number {
  if (!Array.isArray(u) || u.length === 0) {
    return 0;
  }

  const sumKernel = (items: Array<{ u: number[]; w: number }>): number => {
    let total = 0.0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !(item.w > 0) || !Array.isArray(item.u)) continue;
      const d = Math.min(u.length, item.u.length);
      let distSq = 0.0;
      for (let k = 0; k < d; k++) {
        const diff = u[k] - item.u[k];
        distSq += diff * diff;
      }
      total += item.w * Math.exp(-distSq * KNN_INV_TWO_SIGMA_SQ);
    }
    return total;
  };

  const sPos = sumKernel(pos);
  const sNeg = sumKernel(neg);
  if (sPos === 0 && sNeg === 0) {
    return 0;
  }
  return (sPos - sNeg) / (sPos + sNeg + KNN_SHRINKAGE_KAPPA0);
}

import type { Metadata } from "next";
import { CriticBenchView } from "@/components/CriticBenchView";

export const metadata: Metadata = {
  title: "Wallroom — Critic Evaluation & Calibration Bench",
  description: "Grade Wallroom's Critic Agent, measure Cohen's kappa sanity, and calibrate future runs.",
};

export default function CriticPage() {
  return <CriticBenchView />;
}

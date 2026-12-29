import type { Metadata } from "next";
import { Records } from "@/components/records";
export const metadata: Metadata = { title: "Tax records" };
export default function Page() { return <Records />; }

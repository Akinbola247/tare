import type { Metadata } from "next";
import { Cards } from "@/components/cards";
export const metadata: Metadata = { title: "Virtual card" };
export default function Page() { return <Cards />; }

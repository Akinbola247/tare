import type { Metadata } from "next";
import { Reserves } from "@/components/reserves";
export const metadata: Metadata = { title: "Tax reserve" };
export default function Page() { return <Reserves />; }

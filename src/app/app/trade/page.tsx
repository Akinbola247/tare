import { redirect } from "next/navigation";
import { SOL } from "@/lib/types";
export default function Page() { redirect(`/app/trade/${SOL}`); }

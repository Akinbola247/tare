import Link from "next/link";
export default function NotFound() {
 return <main className="standalone"><h1>Page not found</h1><p>The page you requested does not exist.</p><Link className="btn" href="/">Go to Tare</Link></main>;
}

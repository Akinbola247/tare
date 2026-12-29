"use client";
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
 return <main className="standalone"><h1>Something went wrong</h1><p>Please try loading this page again.</p><button className="btn" onClick={reset}>Try again</button></main>;
}

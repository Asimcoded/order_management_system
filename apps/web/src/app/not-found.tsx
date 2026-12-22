import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-5">
      <h1 className="display text-4xl">This page doesn’t exist</h1>
      <p className="text-lg text-muted-foreground">
        The address may be mistyped, or the page has moved.
      </p>
      <Link href="/" className="flex min-h-11 items-center text-lg underline underline-offset-4">
        Go to the home page
      </Link>
    </main>
  );
}

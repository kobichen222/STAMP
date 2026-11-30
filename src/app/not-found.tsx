import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="container-x pt-32 pb-24 text-center">
      <h1 className="page-title">העמוד לא נמצא</h1>
      <p className="mx-auto mt-4 max-w-xl text-base text-muted sm:text-lg">ייתכן שהעמוד הועבר. אפשר לחזור לדף הבית, לעבור לחנות או לעצב חותמת אונליין.</p>
      <div className="mt-8">
        <Link href="/" className="btn-primary">
          דף הבית
        </Link>
      </div>
      <div className="mt-5 flex justify-center gap-6">
        <Link href="/stamps/" className="text-link">
          חנות חותמות
        </Link>
        <Link href="/designer/" className="text-link">
          מעצב החותמות
        </Link>
      </div>
    </div>
  );
}

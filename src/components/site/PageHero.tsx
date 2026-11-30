import { Breadcrumbs } from './Breadcrumbs';

export function PageHero({
  title,
  lead,
  crumbs,
  children,
}: {
  title: string;
  lead?: string;
  crumbs?: { label: string; href?: string }[];
  children?: React.ReactNode;
}) {
  return (
    <section className="bg-white pt-24 pb-8 sm:pt-28 sm:pb-10">
      <div className="container-x">
        {crumbs && <Breadcrumbs items={crumbs} />}
        <h1 className={`${crumbs ? 'mt-4 ' : ''}max-w-3xl text-3xl font-extrabold sm:text-5xl`}>{title}</h1>
        {lead && <p className="mt-3 max-w-2xl text-base text-muted sm:text-lg">{lead}</p>}
        {children}
      </div>
    </section>
  );
}

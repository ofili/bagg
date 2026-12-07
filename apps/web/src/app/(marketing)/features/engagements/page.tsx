import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  FileText,
  Link2,
  Paperclip,
  Wallet,
} from "lucide-react";
import type { Metadata } from "next";

import {
  EngagementIcon,
  EngagementStatusChip,
} from "@/components/engagements/EngagementBadge";
import { Container } from "@/components/marketing/container";
import { FeatureSubnav } from "@/components/marketing/feature-sub-nav";
import { MarketingBreadcrumbStructuredData } from "@/components/marketing/marketing-structured-data";
import { MarketingSection } from "@/components/marketing/marketing-section";
import { PageHero } from "@/components/marketing/page-hero";
import { buttonStyles } from "@/components/ui/button";
import { marketingMetadata } from "@/lib/metadata";

/*
 * Everything this page says is something Bagg does today:
 *  - an accepted quote opens an engagement,
 *  - expenses are logged against it with a receipt and a billable flag,
 *    and billable ones can be added to an invoice,
 *  - a quote can set reimbursable categories, an approval threshold and a
 *    total cap; the client approves or declines through a link,
 *  - going past the cap is a change request the client accepts or declines,
 *  - each engagement shows received, still owed, costs and margin.
 * It does not mention deliverables, file release or retainers: those are not built.
 *
 * Grape marks the engagement layer (DESIGN.md 4.1), so it is used here and
 * only here on the marketing site.
 */

export const metadata: Metadata = marketingMetadata({
  title: "Track Job Costs and Margin for Freelancers",
  description:
    "When a client accepts your quote, Bagg opens an engagement. Log costs against it, get your client's approval when spending goes past what you agreed, and see your margin.",
  path: "/features/engagements",
});

export default function EngagementsFeaturePage() {
  return (
    <>
      <MarketingBreadcrumbStructuredData
        items={[
          { name: "Home", path: "/" },
          { name: "Features", path: "/features" },
          { name: "Engagements", path: "/features/engagements" },
        ]}
      />

      <FeatureSubnav currentPath="/features/engagements" />

      <div>
        <PageHero
          layout="split"
          containerClassName="gap-12 lg:grid-cols-[0.95fr_1.05fr]"
          kicker={
            <span className="inline-flex -rotate-2 border-brut border-ink bg-grape px-3 py-1.5 text-caption font-extrabold uppercase tracking-[0.14em] text-on-grape shadow-brut">
              Engagements
            </span>
          }
          title={
            <>
              See what each job{" "}
              <span className="block text-grape">really earns.</span>
            </>
          }
          titleClassName="text-[3.2rem] leading-[0.98] tracking-[-0.065em] sm:text-[4.5rem]"
          copy={
            <>
              When a client accepts your quote, Bagg opens an engagement for
              the job. Log what you spend, keep your client in the loop when
              costs grow, and see your margin as you go.
            </>
          }
          visual={<EngagementMock />}
        >
          <div className="flex flex-col items-start gap-3 sm:flex-row">
            <Link
              href="/signup"
              className={buttonStyles({
                size: "lg",
                variant: "primary",
                mobileFullWidth: true,
              })}
            >
              Start free
              <ArrowRight aria-hidden className="h-4 w-4" />
            </Link>

            <Link
              href="/features/quotes"
              className={buttonStyles({
                size: "lg",
                variant: "outline",
                mobileFullWidth: true,
              })}
            >
              See quotes
              <ArrowUpRight aria-hidden className="h-4 w-4" />
            </Link>
          </div>
        </PageHero>

        {/* STARTS WITH A YES */}
        <MarketingSection spacing="large" border="both" className="bg-cream">
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="text-caption font-extrabold uppercase tracking-[0.16em] text-grape-ink">
                from quote to job
              </p>
              <h2 className="mt-3 text-title-l font-extrabold tracking-tight text-ink sm:text-4xl">
                It starts when they say yes.
              </h2>
              <p className="mt-4 max-w-xl text-body-l text-text-soft">
                Accept a quote and Bagg opens an engagement for it. It stays
                linked to the quote it came from, so the job and the agreement
                live together.
              </p>
            </div>

            <div className="border-brut border-ink bg-surface p-5 shadow-brut-lg sm:p-7">
              <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                <div className="border-brut border-ink bg-pink p-4 text-on-pink">
                  <FileText aria-hidden className="h-6 w-6" />
                  <p className="mt-4 font-extrabold">Accepted quote</p>
                  <p className="mt-1 text-caption text-on-pink/80">
                    Terms agreed
                  </p>
                </div>

                <div className="flex justify-center">
                  <ArrowRight
                    aria-hidden
                    className="h-6 w-6 rotate-90 sm:rotate-0"
                  />
                </div>

                <div className="border-brut border-ink bg-grape p-4 text-on-grape">
                  <EngagementIcon className="border-on-grape" />
                  <p className="mt-3 font-extrabold">Engagement</p>
                  <p className="mt-1 text-caption text-on-grape/90">
                    Opened for you
                  </p>
                </div>
              </div>

              <div className="mt-5 border-t-2 border-ink pt-4">
                <p className="font-extrabold text-ink">
                  Nothing extra to set up.
                </p>
                <p className="mt-1 text-caption text-text-muted">
                  Invoices and payments still work exactly as they did.
                </p>
              </div>
            </div>
          </div>
        </MarketingSection>

        {/* COSTS */}
        <MarketingSection
          spacing="large"
          border="both"
          className="bg-grape text-on-grape"
        >
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="text-caption font-extrabold uppercase tracking-[0.16em]">
                keep costs with the job
              </p>
              <h2 className="mt-3 text-title-l font-extrabold tracking-tight sm:text-4xl">
                Log every cost where it happened.
              </h2>
              <p className="mt-4 max-w-xl text-body-l text-on-grape/90">
                Add expenses to the engagement, attach the receipt and mark
                whether you can bill them back. Billable ones can go straight
                onto an invoice.
              </p>
            </div>

            <div className="border-brut border-ink bg-surface p-5 text-text shadow-brut-lg sm:p-7">
              <p className="text-caption font-extrabold uppercase tracking-[0.14em] text-text-muted">
                Costs on this job
              </p>

              <div className="mt-5 space-y-3">
                <CostRow title="Location hire" billable />
                <CostRow title="Printing" billable />
                <CostRow title="Software subscription" billable={false} />
              </div>

              <div className="mt-5 border-t-2 border-ink pt-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center border-brut border-ink bg-surface-tint">
                    <Paperclip aria-hidden className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="font-extrabold text-ink">
                      the receipt stays with the cost.
                    </p>
                    <p className="mt-1 text-caption text-text-muted">
                      Attach it when you add the expense, and find it later.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </MarketingSection>

        {/* LIMITS AND APPROVAL */}
        <MarketingSection
          spacing="large"
          border="both"
          className="bg-sun text-on-sun"
        >
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="text-caption font-extrabold uppercase tracking-[0.16em]">
                no surprise bills
              </p>
              <h2 className="mt-3 text-title-l font-extrabold tracking-tight sm:text-4xl">
                Agree the limits before you spend.
              </h2>
              <p className="mt-4 max-w-xl text-body-l text-on-sun/80">
                Set the rules in the quote: which costs you can claim back, the
                amount above which one needs a yes, and a cap for the whole job.
              </p>
            </div>

            <div className="border-brut border-ink bg-surface p-5 text-text shadow-brut-lg sm:p-7">
              <p className="text-caption font-extrabold uppercase tracking-[0.14em] text-text-muted">
                What you can set
              </p>

              <div className="mt-5 space-y-3">
                <Rule
                  title="Costs you can claim back"
                  copy="Pick the categories, like travel or printing."
                />
                <Rule
                  title="Approval above an amount"
                  copy="One cost over the limit waits for your client's yes."
                />
                <Rule
                  title="A cap for the whole job"
                  copy="Total spending stays inside what you agreed."
                />
              </div>

              <div className="mt-5 border-t-2 border-ink pt-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center border-brut border-ink bg-grape text-on-grape">
                    <Link2 aria-hidden className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="font-extrabold text-ink">
                      your client answers from a link.
                    </p>
                    <p className="mt-1 text-caption text-text-muted">
                      They approve or decline without creating an account. Need
                      to go past the cap? Send a change request and they answer
                      it the same way.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </MarketingSection>

        {/* MARGIN */}
        <MarketingSection spacing="large" border="both" className="bg-cream">
          <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="text-caption font-extrabold uppercase tracking-[0.16em] text-grape-ink">
                know your margin
              </p>
              <h2 className="mt-3 text-title-l font-extrabold tracking-tight text-ink sm:text-4xl">
                See what&apos;s left after the costs.
              </h2>
              <p className="mt-4 max-w-xl text-body-l text-text-soft">
                Each engagement shows what you&apos;ve been paid, what&apos;s
                still owed, what you&apos;ve spent and your margin, all in one
                place.
              </p>
            </div>

            <div className="border-brut border-ink bg-surface p-5 shadow-brut-lg sm:p-7">
              <p className="text-caption font-extrabold uppercase tracking-[0.14em] text-text-muted">
                This job so far
              </p>

              <dl className="mt-5 space-y-3">
                <MarginRow label="Received" hint="payments you've confirmed" />
                <MarginRow label="Still owed" hint="invoiced, not yet paid" />
                <MarginRow label="Costs" hint="everything you've logged" />
                <MarginRow label="Margin" hint="received, less costs" strong />
              </dl>

              <div className="mt-5 border-t-2 border-ink pt-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center border-brut border-ink bg-surface-tint">
                    <Wallet aria-hidden className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="font-extrabold text-ink">
                      only confirmed payments count.
                    </p>
                    <p className="mt-1 text-caption text-text-muted">
                      A client saying they&apos;ve paid isn&apos;t the same as
                      you seeing the money, so Bagg waits for you to confirm.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </MarketingSection>

        {/* CTA */}
        <section className="bg-cream py-20 sm:py-28">
          <Container>
            <div className="relative border-brut border-ink bg-grape p-7 text-on-grape shadow-brut-lg sm:p-10">
              <span className="absolute -right-2 -top-3 rotate-3 border-brut border-ink bg-sun px-3 py-2 text-caption font-extrabold uppercase text-on-sun shadow-brut">
                know your margin
              </span>

              <div className="max-w-2xl">
                <p className="text-caption font-extrabold uppercase tracking-[0.16em]">
                  before the next job
                </p>
                <h2 className="mt-3 text-[2.5rem] font-extrabold leading-[1] tracking-[-0.055em] sm:text-5xl">
                  Start with a quote.
                </h2>
                <p className="mt-4 max-w-xl text-body-l text-on-grape/90">
                  Send a quote. When it&apos;s accepted, the engagement is
                  already there.
                </p>
                <Link
                  href="/signup"
                  className={`${buttonStyles({ size: "lg", variant: "outline" })} mt-7`}
                >
                  Start free <ArrowRight aria-hidden className="h-4 w-4" />
                </Link>
              </div>
            </div>
          </Container>
        </section>
      </div>
    </>
  );
}

function EngagementMock() {
  return (
    <div className="relative mx-auto w-full max-w-[36rem] pb-5 pr-5">
      <div className="absolute inset-0 -rotate-3 border-brut border-ink bg-sun" />
      <div className="relative border-brut border-ink bg-surface p-5 shadow-brut-lg sm:p-7">
        <div className="flex items-start justify-between gap-4 border-b-2 border-ink pb-5">
          <div className="flex min-w-0 items-start gap-3">
            <EngagementIcon />
            <div className="min-w-0">
              <p className="font-mono text-caption text-text-muted">ENG-0001</p>
              <h2 className="mt-1 text-xl font-extrabold tracking-tight text-ink">
                Brand identity project
              </h2>
            </div>
          </div>
          <EngagementStatusChip status="active" />
        </div>

        <dl className="space-y-3 py-5">
          <MarginRow label="Received" />
          <MarginRow label="Costs" />
          <MarginRow label="Margin" strong />
        </dl>

        <div className="flex items-center justify-between gap-4 border-t-2 border-ink pt-4">
          <p className="text-caption font-bold text-text-muted">Expense cap</p>
          <p className="font-mono text-caption font-bold text-text">000,000</p>
        </div>
      </div>

      <div className="absolute -bottom-1 -left-2 -rotate-6 border-brut border-ink bg-grape px-3 py-2 text-caption font-extrabold uppercase text-on-grape shadow-brut">
        know your margin.
      </div>
    </div>
  );
}

function CostRow({ title, billable }: { title: string; billable: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-brut border-ink bg-cream p-3">
      <div className="min-w-0">
        <p className="truncate font-extrabold text-ink">{title}</p>
        <p className="text-caption text-text-muted">
          {billable ? "Billable to your client" : "Your own cost"}
        </p>
      </div>
      <span className="shrink-0 font-mono text-caption font-bold text-text">
        000,000
      </span>
    </div>
  );
}

function Rule({ title, copy }: { title: string; copy: string }) {
  return (
    <div className="flex items-center gap-3 border-brut border-ink bg-cream p-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center border-brut border-ink bg-sun text-on-sun shadow-brut">
        <Check aria-hidden className="h-5 w-5" />
      </span>
      <div>
        <p className="font-extrabold text-ink">{title}</p>
        <p className="text-caption text-text-muted">{copy}</p>
      </div>
    </div>
  );
}

function MarginRow({
  label,
  hint,
  strong = false,
}: {
  label: string;
  hint?: string;
  strong?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-4 ${strong ? "border-t-2 border-ink pt-3" : ""}`}
    >
      <div>
        <dt className={strong ? "font-extrabold text-ink" : "font-bold text-ink"}>
          {label}
        </dt>
        {hint ? (
          <dd className="text-caption text-text-muted">{hint}</dd>
        ) : null}
      </div>
      <span
        className={`font-mono ${strong ? "text-lg font-extrabold text-grape-ink" : "text-caption font-bold text-text"}`}
      >
        NGN 000,000
      </span>
    </div>
  );
}

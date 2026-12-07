"use client";

import React, { useState, useEffect, useCallback, type ReactNode } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { BaggApiError } from "@bagg/api-client";
import {
    AlertCircle,
    Check,
    Clock,
    Loader2,
    Sparkles,
    XCircle,
    RotateCcw,
} from "lucide-react";
import { BagCharacter } from "@/components/brand";
import { DocumentComments } from "@/components/comments/DocumentComments";
import { DownloadPdfButton } from "@/components/documents/DownloadPdfButton";
import { QuoteRespondBar } from "@/components/mobile/QuoteRespondBar";
import { Money } from "@/components/money/Money";
import { StatusPill } from "@/components/status";
import {
    Button,
    Card,
    Dialog,
    TextArea,
    TextField,
    Alert,
    buttonStyles,
} from "@/components/ui";
import { formatDate } from "@/lib/date";
import { cn } from "@/lib/cn";
import { api } from "@/lib/api";

interface LineItem {
    id: string;
    position: number;
    description: string;
    quantity: number;
    unit_price_minor: number;
    total_minor: number;
}

interface PublicQuoteData {
    id: string;
    quote_number: string;
    currency: string;
    status: string;
    effective_status?: string | null;
    user_facing_status?: string | null;
    is_expired: boolean;
    issue_date: string;
    expires_at: string;
    items: LineItem[];
    subtotal_minor: number;
    discount_minor: number;
    tax_rate_percent: number;
    tax_minor: number;
    total_minor: number;
    wht_rate_percent: number;
    wht_minor: number;
    net_payable_minor: number;
    deposit_percentage?: number | null;
    deposit_amount_minor?: number | null;
    has_expense_policy?: boolean;
    expense_policy?: {
        reimbursable_categories?: string[];
        per_expense_threshold_minor?: number | null;
        total_expense_cap_minor?: number | null;
        client_approval_required?: boolean;
    } | null;
    acceptance_consent_text: string;
    notes?: string | null;
    business_name: string;
    business_logo_url?: string | null;
    business_brand_color?: string | null;
    client_name?: string | null;
    viewed_at?: string | null;
    accepted_at?: string | null;
    accepted_by_name?: string | null;
    declined_at?: string | null;
    decline_reason?: string | null;
    invoice_id?: string | null;
    invoice_number?: string | null;
    invoice_status?: string | null;
    show_badge: boolean;
    version: number;
}

function Row({
                 label,
                 children,
                 strong,
             }: {
    label: string;
    children: ReactNode;
    strong?: boolean;
}) {
    return (
        <div
            className={cn(
                "flex items-baseline justify-between gap-4",
                strong && "font-extrabold",
            )}
        >
      <span className={strong ? "text-body-l" : "text-body text-text-soft"}>
        {label}
      </span>
            <span className="text-right">{children}</span>
        </div>
    );
}

export default function PublicQuotePage() {
    const params = useParams();
    const token = params?.token as string;

    const [quote, setQuote] = useState<PublicQuoteData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [showAcceptDialog, setShowAcceptDialog] = useState(false);
    const [acceptName, setAcceptName] = useState("");
    const [agreedToTerms, setAgreedToTerms] = useState(false);
    const [accepting, setAccepting] = useState(false);
    const [acceptError, setAcceptError] = useState<string | null>(null);

    const [showReviewDialog, setShowReviewDialog] = useState(false);
    const [reviewReason, setReviewReason] = useState("");
    const [requestingReview, setRequestingReview] = useState(false);
    const [reviewError, setReviewError] = useState<string | null>(null);

    const [showDeclineDialog, setShowDeclineDialog] = useState(false);
    const [declineReason, setDeclineReason] = useState("");
    const [declining, setDeclining] = useState(false);
    const [declineError, setDeclineError] = useState<string | null>(null);

    const fetchQuote = useCallback(async () => {
        if (!token) return;

        try {
            setLoading(true);
            setError(null);

            const data = await api.public.get("/quotes/share/{token}", {
                pathParams: { token },
            });

            setQuote(data as PublicQuoteData);
        } catch (err) {
            setError(
                err instanceof BaggApiError && err.status === 404
                    ? "Quote not found or link has expired."
                    : err instanceof Error
                        ? err.message
                        : "Unable to load quotes details.",
            );
        } finally {
            setLoading(false);
        }
    }, [token]);

    useEffect(() => {
        void fetchQuote();
    }, [fetchQuote]);

    const handleAcceptQuote = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!quote) {
            setAcceptError("Quote details are not loaded. Refresh and try again.");
            return;
        }

        if (!acceptName.trim()) {
            setAcceptError("Please enter your full name to accept this quote.");
            return;
        }

        if (!agreedToTerms) {
            setAcceptError("You must confirm that you agree to the quote terms.");
            return;
        }

        try {
            setAccepting(true);
            setAcceptError(null);

            const updated = await api.public.post(
                "/quotes/share/{token}/accept",
                {
                    accepted_by_name: acceptName.trim(),
                    version: quote.version,
                    agreed_to_terms: agreedToTerms,
                },
                { pathParams: { token } },
            );

            setQuote(updated as PublicQuoteData);
            setShowAcceptDialog(false);
        } catch (err) {
            setAcceptError(
                err instanceof Error ? err.message : "Failed to accept the quote.",
            );
        } finally {
            setAccepting(false);
        }
    };

    const handleRequestReview = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!reviewReason.trim()) {
            setReviewError("Please describe the adjustments or questions you have.");
            return;
        }

        try {
            setRequestingReview(true);
            setReviewError(null);

            const updated = await api.public.post(
                "/quotes/share/{token}/request-review",
                { reason: reviewReason.trim() },
                { pathParams: { token } },
            );

            setQuote(updated as PublicQuoteData);
            setShowReviewDialog(false);
        } catch (err) {
            setReviewError(
                err instanceof Error ? err.message : "Failed to request review.",
            );
        } finally {
            setRequestingReview(false);
        }
    };

    const handleDeclineQuote = async (e: React.FormEvent) => {
        e.preventDefault();

        try {
            setDeclining(true);
            setDeclineError(null);

            const updated = await api.public.post(
                "/quotes/share/{token}/decline",
                { reason: declineReason.trim() || undefined },
                { pathParams: { token } },
            );

            setQuote(updated as PublicQuoteData);
            setShowDeclineDialog(false);
        } catch (err) {
            setDeclineError(
                err instanceof Error ? err.message : "Failed to decline the quote.",
            );
        } finally {
            setDeclining(false);
        }
    };

    const openAcceptDialog = () => {
        setAcceptError(null);
        setAgreedToTerms(false);
        setShowAcceptDialog(true);
    };

    if (loading) {
        return (
            <div
                role="status"
                className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-cream p-6 text-text-muted"
            >
                <Loader2 aria-hidden className="h-8 w-8 animate-spin" />
                <p className="text-body">Loading your quote</p>
            </div>
        );
    }

    if (error || !quote) {
        return (
            <div className="flex min-h-dvh items-center justify-center bg-cream p-6">
                <Card zone="calm" className="w-full max-w-md space-y-4 p-6 text-center">
                    <AlertCircle aria-hidden className="mx-auto h-10 w-10" />
                    <h1 className="text-title">quote unavailable</h1>
                    <p className="text-body text-text-soft">
                        {error || "Quote could not be found."}
                    </p>
                    <Link
                        href="/"
                        className={buttonStyles({ variant: "outline", zone: "calm" })}
                    >
                        Visit bagg
                    </Link>
                </Card>
            </div>
        );
    }

    const displayStatus = quote.user_facing_status || quote.status;
    const isAccepted = quote.status === "accepted";
    const isDeclined = quote.status === "declined";
    const isConverted = quote.status === "converted";
    const isExpired = quote.is_expired || displayStatus === "expired";
    const canRespond = !isAccepted && !isDeclined && !isConverted && !isExpired;

    const brandColor = quote.business_brand_color || "var(--bagg-mango)";
    const initials = (quote.business_name || "b")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0])
        .join("")
        .toLowerCase();

    const shareUrl = typeof window !== "undefined" ? window.location.origin : "";
    const whatsappText = encodeURIComponent(
        `Hi, I’d like to discuss quote ${quote.quote_number}: ${shareUrl}/q/${token}`,
    );

    return (
        <div
            className={cn(
                "min-h-dvh bg-cream p-4 sm:p-6 lg:p-8",
                canRespond && "pb-40 sm:pb-6",
            )}
        >
            <div className="mx-auto max-w-xl space-y-6">
                <div className="flex justify-end print:hidden">
                    <DownloadPdfButton
                        href={`/api/quotes/share/${encodeURIComponent(token)}/pdf`}
                        documentLabel="quote"
                    />
                </div>

                {isAccepted && (
                    <Card zone="calm" tone="peach" className="flex items-start gap-3">
                        <BagCharacter size={44} mood="celebrating" decorative />
                        <div>
                            <p className="text-body font-extrabold">Quote accepted</p>
                            <p className="text-body text-text-soft">
                                Accepted by{" "}
                                <span className="font-medium text-text">
                  {quote.accepted_by_name}
                </span>
                                {quote.accepted_at
                                    ? ` on ${formatDate(quote.accepted_at)}`
                                    : ""}
                                .
                            </p>
                        </div>
                    </Card>
                )}

                {isDeclined && (
                    <Card zone="calm" tone="peach" className="flex items-start gap-3">
                        <XCircle aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
                        <div>
                            <p className="text-body font-extrabold">Quote declined</p>
                            <p className="text-body text-text-soft">
                                {quote.decline_reason
                                    ? `Feedback: ${quote.decline_reason}`
                                    : "Declined by the client."}
                            </p>
                        </div>
                    </Card>
                )}

                {isConverted && (
                    <Card zone="calm" tone="peach" className="flex items-start gap-3">
                        <Sparkles aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
                        <div>
                            <p className="text-body font-extrabold">Now an invoice</p>
                            <p className="text-body text-text-soft">
                                This quote was approved and became invoice{" "}
                                {quote.invoice_number || ""}.
                            </p>
                        </div>
                    </Card>
                )}

                {isExpired && !isAccepted && (
                    <Card zone="calm" tone="peach" className="flex items-start gap-3">
                        <Clock aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
                        <div>
                            <p className="text-body font-extrabold">This quote has expired</p>
                            <p className="text-body text-text-soft">
                                The offer lapsed on {formatDate(quote.expires_at)}. Ask for an
                                updated quote.
                            </p>
                        </div>
                    </Card>
                )}

                <article className="overflow-hidden border-brut border-ink bg-surface">
                    <div className="h-1.5" style={{ backgroundColor: brandColor }} />

                    <div className="space-y-6 p-5 sm:p-6">
                        <header className="flex items-start justify-between gap-4">
                            <div className="flex min-w-0 items-center gap-3">
                                {quote.business_logo_url ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                        src={quote.business_logo_url}
                                        alt=""
                                        className="h-10 w-10 shrink-0 rounded-full object-cover"
                                    />
                                ) : (
                                    <span
                                        aria-hidden
                                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-peach-chip text-body font-extrabold"
                                    >
                    {initials}
                  </span>
                                )}
                                <div className="min-w-0">
                                    <h1 className="truncate text-heading">
                                        {quote.business_name}
                                    </h1>
                                    <p className="text-body text-text-soft">
                                        Prepared for{" "}
                                        <span className="font-medium text-text">
                      {quote.client_name || "you"}
                    </span>
                                    </p>
                                </div>
                            </div>
                            <StatusPill status={displayStatus} />
                        </header>

                        <div className="space-y-1 bg-surface-sunken p-4">
                            <p className="text-body text-text-soft">
                                Quote {quote.quote_number}
                            </p>
                            <p className="text-body-l">
                                Issued {formatDate(quote.issue_date)} ·{" "}
                                <span
                                    className={cn(
                                        "font-extrabold",
                                        isExpired && "text-status-late-fg",
                                    )}
                                >
                  Valid until {formatDate(quote.expires_at)}
                </span>
                            </p>
                            <p className="pt-2 text-caption text-text-muted">
                                Net payable ({quote.currency})
                            </p>
                            <Money
                                amountMinor={quote.net_payable_minor}
                                currency={quote.currency}
                                className="block text-amount-l sm:text-amount-xl"
                                hideCurrencyCode
                            />
                        </div>

                        <section aria-labelledby="scope-heading" className="space-y-3">
                            <h2 id="scope-heading" className="text-heading">
                                scope and deliverables
                            </h2>
                            <ul className="divide-y divide-line-subtle border-brut-thin border-ink bg-surface">
                                {quote.items.map((item) => (
                                    <li
                                        key={item.id}
                                        className="flex items-center justify-between gap-3 p-3"
                                    >
                                        <div className="min-w-0 flex-1">
                                            <p className="text-body font-medium">
                                                {item.description}
                                            </p>
                                            <p className="text-caption text-text-muted">
                                                {item.quantity} ×{" "}
                                                <Money
                                                    amountMinor={item.unit_price_minor}
                                                    currency={quote.currency}
                                                    variant="muted"
                                                    hideCurrencyCode
                                                />
                                            </p>
                                        </div>
                                        <Money
                                            amountMinor={item.total_minor}
                                            currency={quote.currency}
                                            className="text-amount-s"
                                            hideCurrencyCode
                                        />
                                    </li>
                                ))}
                            </ul>
                        </section>

                        <section aria-label="Totals" className="space-y-2">
                            <Row label="Subtotal">
                                <Money
                                    amountMinor={quote.subtotal_minor}
                                    currency={quote.currency}
                                    hideCurrencyCode
                                />
                            </Row>
                            {quote.discount_minor > 0 && (
                                <Row label="Discount">
                                    −
                                    <Money
                                        amountMinor={quote.discount_minor}
                                        currency={quote.currency}
                                        hideCurrencyCode
                                    />
                                </Row>
                            )}
                            {quote.tax_rate_percent > 0 && (
                                <Row label={`VAT (${quote.tax_rate_percent}%)`}>
                                    <Money
                                        amountMinor={quote.tax_minor}
                                        currency={quote.currency}
                                        hideCurrencyCode
                                    />
                                </Row>
                            )}
                            {quote.wht_rate_percent > 0 && (
                                <>
                                    <Row label="Gross total">
                                        <Money
                                            amountMinor={quote.total_minor}
                                            currency={quote.currency}
                                            hideCurrencyCode
                                        />
                                    </Row>
                                    <Row
                                        label={`Less withholding tax (${quote.wht_rate_percent}%)`}
                                    >
                                        −
                                        <Money
                                            amountMinor={quote.wht_minor}
                                            currency={quote.currency}
                                            hideCurrencyCode
                                        />
                                    </Row>
                                </>
                            )}
                            <div className="border-t border-line pt-3">
                                <Row label="Net payable" strong>
                                    <Money
                                        amountMinor={quote.net_payable_minor}
                                        currency={quote.currency}
                                        className="text-amount-m"
                                        hideCurrencyCode
                                    />
                                </Row>
                            </div>
                        </section>

                        {quote.deposit_percentage && quote.deposit_percentage > 0 ? (
                            <Card zone="calm" tone="peach" className="space-y-1">
                                <p className="text-body font-extrabold">
                                    Deposit on acceptance: {quote.deposit_percentage}%
                                </p>
                                <p className="text-body text-text-soft">
                                    When you accept, an initial deposit of{" "}
                                    <Money
                                        amountMinor={quote.deposit_amount_minor || 0}
                                        currency={quote.currency}
                                        variant="inherit"
                                        className="font-extrabold text-text"
                                    />{" "}
                                    is due to start the work.
                                </p>
                            </Card>
                        ) : null}

                        {quote.has_expense_policy && quote.expense_policy ? (
                            <Card zone="calm" className="space-y-1.5">
                                <p className="text-body font-extrabold">
                                    Reimbursable expense policy
                                </p>
                                {quote.expense_policy.reimbursable_categories &&
                                    quote.expense_policy.reimbursable_categories.length > 0 && (
                                        <p className="text-body text-text-soft">
                                            Eligible categories:{" "}
                                            <span className="font-bold text-text">
                        {quote.expense_policy.reimbursable_categories
                            .map((category) => category.replace(/_/g, " "))
                            .join(", ")}
                      </span>
                                        </p>
                                    )}
                                {quote.expense_policy.per_expense_threshold_minor != null && (
                                    <p className="text-body text-text-soft">
                                        Client approval required above{" "}
                                        <Money
                                            amountMinor={
                                                quote.expense_policy.per_expense_threshold_minor
                                            }
                                            currency={quote.currency}
                                            variant="inherit"
                                            className="font-bold text-text"
                                        />
                                        .
                                    </p>
                                )}
                                {quote.expense_policy.total_expense_cap_minor != null && (
                                    <p className="text-body text-text-soft">
                                        Total reimbursable expense cap:{" "}
                                        <Money
                                            amountMinor={quote.expense_policy.total_expense_cap_minor}
                                            currency={quote.currency}
                                            variant="inherit"
                                            className="font-bold text-text"
                                        />
                                        .
                                    </p>
                                )}
                            </Card>
                        ) : null}

                        {quote.notes && (
                            <Card zone="calm">
                                <h2 className="text-heading">Notes</h2>
                                <p className="mt-2 whitespace-pre-line text-body text-text-soft">
                                    {quote.notes}
                                </p>
                            </Card>
                        )}

                        {canRespond && (
                            <div className="space-y-3 border-t border-line pt-5">
                                <p className="text-body text-text-soft">
                                    Happy with the scope and price? Accept to get started.
                                </p>
                                <div className="hidden space-y-3 sm:block">
                                    <Button
                                        zone="calm"
                                        size="lg"
                                        fullWidth
                                        onClick={openAcceptDialog}
                                    >
                                        <Check aria-hidden className="h-4 w-4" /> Accept quote
                                    </Button>
                                    <div className="grid grid-cols-2 gap-3">
                                        <Button
                                            variant="outline"
                                            zone="calm"
                                            size="lg"
                                            onClick={() => setShowReviewDialog(true)}
                                        >
                                            <RotateCcw aria-hidden="true" className="h-4 w-4" />{" "}
                                            Request changes
                                        </Button>
                                        <Button
                                            variant="outline"
                                            zone="calm"
                                            size="lg"
                                            onClick={() => setShowDeclineDialog(true)}
                                        >
                                            Decline
                                        </Button>
                                    </div>
                                </div>
                                <div className="text-center">
                                    <a
                                        href={`https://wa.me/?text=${whatsappText}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className={buttonStyles({ variant: "link" })}
                                    >
                                        Discuss on WhatsApp
                                    </a>
                                </div>
                            </div>
                        )}
                    </div>
                </article>

                <DocumentComments
                    documentType="quote"
                    documentId={quote.id}
                    isPublicView={true}
                    shareToken={token}
                    documentNumber={quote.quote_number}
                />

                {quote.show_badge && (
                    <div className="text-center">
                        <Link
                            href="/"
                            target="_blank"
                            className="inline-flex min-h-11 items-center gap-2 text-caption text-text-muted hover:text-text"
                        >
                            <BagCharacter size={20} decorative />
                            <span>
                Sent with bagg. Free invoices and quotes for African
                freelancers.
              </span>
                        </Link>
                    </div>
                )}
            </div>

            {canRespond && (
                <QuoteRespondBar
                    netPayableMinor={quote.net_payable_minor}
                    currency={quote.currency}
                    onAccept={openAcceptDialog}
                    onDecline={() => setShowDeclineDialog(true)}
                />
            )}

            <Dialog
                open={showAcceptDialog}
                onClose={() => !accepting && setShowAcceptDialog(false)}
                title="Accept this quote"
                description="By confirming, you approve the scope, pricing and commercial terms in this quote."
                className="max-h-[92dvh] overflow-y-auto"
            >
                <form onSubmit={handleAcceptQuote} className="space-y-4">
                    <div className="bg-surface-sunken p-3 text-body">
            <span className="text-text-soft">
              {quote.quote_number} · Net payable:{" "}
            </span>
                        <Money
                            amountMinor={quote.net_payable_minor}
                            currency={quote.currency}
                            variant="inherit"
                            className="font-extrabold text-text"
                        />
                    </div>

                    <TextField
                        label="Your full name or authorised signatory"
                        required
                        placeholder="e.g. Amara Okonkwo"
                        value={acceptName}
                        onChange={(e) => setAcceptName(e.target.value)}
                    />

                    <label className="flex items-start gap-3 rounded border border-line p-3 text-body">
                        <input
                            type="checkbox"
                            className="mt-1 h-4 w-4 shrink-0 accent-ink"
                            checked={agreedToTerms}
                            onChange={(e) => setAgreedToTerms(e.target.checked)}
                            disabled={accepting}
                        />
                        <span>{quote.acceptance_consent_text}</span>
                    </label>

                    {acceptError && <Alert variant="error">{acceptError}</Alert>}

                    <div className="grid grid-cols-2 gap-3 pt-2">
                        <Button
                            type="button"
                            variant="outline"
                            zone="calm"
                            size="lg"
                            disabled={accepting}
                            onClick={() => setShowAcceptDialog(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            zone="calm"
                            size="lg"
                            loading={accepting}
                            disabled={!agreedToTerms || !acceptName.trim()}
                        >
                            Confirm & accept
                        </Button>
                    </div>
                </form>
            </Dialog>

            <Dialog
                open={showDeclineDialog}
                onClose={() => !declining && setShowDeclineDialog(false)}
                title="Decline this quote"
                description="Tell them why it did not fit so they can adjust the proposal."
                className="max-h-[92dvh] overflow-y-auto"
            >
                <form onSubmit={handleDeclineQuote} className="space-y-4">
                    <TextArea
                        label="Reason"
                        optional
                        rows={4}
                        placeholder="For example: budget changed, timeline too tight, or the scope changed."
                        value={declineReason}
                        onChange={(e) => setDeclineReason(e.target.value)}
                    />

                    {declineError && <Alert variant="error">{declineError}</Alert>}

                    <div className="grid grid-cols-2 gap-3 pt-2">
                        <Button
                            type="button"
                            variant="outline"
                            zone="calm"
                            size="lg"
                            disabled={declining}
                            onClick={() => setShowDeclineDialog(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            variant="danger"
                            zone="calm"
                            size="lg"
                            loading={declining}
                        >
                            Decline quote
                        </Button>
                    </div>
                </form>
            </Dialog>

            <Dialog
                open={showReviewDialog}
                onClose={() => !requestingReview && setShowReviewDialog(false)}
                title="Request changes"
                description="Tell them what to adjust. The quote stays open so they can revise it."
                className="max-h-[92dvh] overflow-y-auto"
            >
                <form onSubmit={handleRequestReview} className="space-y-4">
                    <div className="space-y-1 border-brut-thin border-ink bg-surface-sunken p-3">
                        <p className="text-caption font-extrabold uppercase tracking-wide text-text-muted">
                            Requesting changes to
                        </p>
                        <p className="text-body font-extrabold text-text">
                            Quote {quote.quote_number}
                        </p>
                        <p className="text-caption text-text-muted">
                            Net payable:{" "}
                            <Money
                                amountMinor={quote.net_payable_minor}
                                currency={quote.currency}
                                variant="inherit"
                                className="font-extrabold text-text"
                            />
                        </p>
                    </div>

                    <TextArea
                        label="What should change?"
                        required
                        rows={5}
                        hint="Be specific about line items, pricing, dates or scope."
                        placeholder="For example: split the deposit into two payments, or add a line for photography."
                        value={reviewReason}
                        onChange={(e) => setReviewReason(e.target.value)}
                    />

                    {reviewError && <Alert variant="error">{reviewError}</Alert>}

                    <div className="grid grid-cols-2 gap-3 pt-2">
                        <Button
                            type="button"
                            variant="outline"
                            zone="calm"
                            size="lg"
                            disabled={requestingReview}
                            onClick={() => setShowReviewDialog(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            zone="calm"
                            size="lg"
                            loading={requestingReview}
                        >
                            Send request
                        </Button>
                    </div>
                </form>
            </Dialog>
        </div>
    );
}
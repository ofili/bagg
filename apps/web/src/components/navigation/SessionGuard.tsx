"use client";

/*
* Handles an expired or revoked session inside the signed-in app.
*
* The middleware can only see that a cookie exists, so an expired cookie lets people
* into pages whose data calls then fail with 401 and show "could not load" messages.
* This watches API responses and, on the first 401, clears the cookie (logout) and
* sends the person to /login?expired=1&next=<where they are>.
*
* Mount once in (app)/layout.tsx. It only wraps fetch while the signed-in app is open,
* so public pages (/i, /q, /r) are untouched. /api/auth/* is ignored on purpose:
* a wrong login code must not look like an expired session. /api/control* is
* ignored too: staff endpoints use a separate session cookie, so their 401 does
* not mean the customer has been signed out.
* Note: it treats 401 as "signed out". If your API ever returns 401 for anything else,
* narrow the check.
 */

import { useEffect } from "react";

/** Where an expired session sends the person, so they come back to the same page afterwards. */
export function expiredLoginUrl(next: string): string {
    return `/login?expired=1&next=${encodeURIComponent(next)}`;
}

export function SessionGuard() {
    useEffect(() => {
        const original = window.fetch;
        let redirecting = false;

        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const res = await original(...args);
            if (res.status == 401 && !redirecting) {
                const input = args[0];
                const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
                const target = new URL(raw, window.location.origin);
                // Only Bagg's own API says anything about Bagg's session. A 401 from
                // another site (a payment provider, say) must not sign the person out.
                // Auth and staff/control-plane routes are excluded: authentication
                // failures and the separate staff cookie are not customer expiry.
                const path = target.pathname;
                const isCustomerApi =
                    path.startsWith('/api/') &&
                    !path.startsWith('/api/auth') &&
                    !path.startsWith('/api/control');

                if (target.origin === window.location.origin && isCustomerApi) {
                    redirecting = true;
                    const next = window.location.pathname + window.location.search;
                    original('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {}).finally(() =>
                    // A hard navigation is deliberate: it drops all cached
                    // client state after the session has been revoked.
                    window.location.assign(expiredLoginUrl(next)));
                }
            }
            return res
        };
        return () => {
            window.fetch = original;
        };
    }, []);
    return null
}
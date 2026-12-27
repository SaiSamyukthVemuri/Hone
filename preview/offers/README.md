# HON-318 · Review subscription offers locally

From the repository root with development dependencies installed, run

    node_modules/.bin/vite --config preview/offers/vite.config.mjs --host 127.0.0.1

Open the printed loopback URL. Use synthetic dates. This is an isolated preview. It has no Admin route, persistence, customer details, provider calls or email. Stop the local server after review.

Check all 14 templates, both plans where available, a January 31 start and the six-month price change. Standard prices come from PLANS. Dates are studio calendar dates. The example anchors renewals to the original day where possible. A trial starts its recurring calendar at trial end. The intro is one dollar total for the named period. No-card trials require a fresh decision. Founding rates continue indefinitely. Confirm those choices before building acceptance and provider scheduling. Monthly figures exclude taxes, fees and one-time payments.

The calculator also accepts custom non-stacking terms in integer cents or whole percentages. Preview bounds are 1–24 introductory or discounted months and 1–365 trial days. These are local input limits only. Frozen preview results are not accepted agreements. Saving and versioning offers, enforcing redemption limits, presenting terms for acceptance and reconciling actual invoices remain separate tasks.

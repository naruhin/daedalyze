# The old start address of the demo opens the page of the project

- The demo wrote `#/context` into the address of everyone who opened it at the root of the site. Browsers remember that
  address, and `site/index.html` took it for a link to a screen and sent it on to `demo/`, so these visitors never saw the
  page. Now `#/context` and `#/` without a query stay on the page and are taken off the address.
- Links to a screen (`?route=`, `?tab=`, any other `#/…`) are sent on as before.
- Checked in Chrome on the built site: both kinds of addresses.

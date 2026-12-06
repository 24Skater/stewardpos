# Email and SMS

## Email

Choose the email provider under **Admin > Settings > Email**: Off, SMTP, SendGrid, Mailgun, Postmark or Resend
(hosted shops also see Platform add-on; see [Hosted shops](#hosted-shops-platform-add-on-or-your-own-provider)).
Credentials are stored encrypted (they need `CREDENTIALS_KEY`, as for payments) and are never
shown again; leave a field blank to keep the stored value.

- **Off** sends nothing. A send attempt is recorded as `failed` with "Email is off".
- **Not chosen yet**: installs that never touched this setting keep using the environment
  variables (`EMAIL_ADAPTER`, `EMAIL_SMTP_*`, `EMAIL_RESEND_API_KEY`), so upgrading changes nothing.
- **Test send**: save first, then enter an address and press Test send. The result is the real
  outcome from the provider.

Only `sent` means a provider accepted the message. `logged` means it was written to the server
log because no provider is configured; it was not delivered.

### Setup per provider

| Provider | Fields | Where to get them |
|---|---|---|
| SMTP | host, port, username, password, From | Your mail host's SMTP settings. |
| SendGrid | API key, From | SendGrid > Settings > API Keys (Mail Send permission). The From address must be a verified sender. |
| Mailgun | API key, sending domain, region (blank, or `eu`), From | Mailgun > Sending > Domains, and the account API key. The From address must be on the verified domain. |
| Postmark | server token, From | Postmark > your server > API Tokens. The From address must be a confirmed sender signature. |
| Resend | API key, From | Resend > API Keys. The From domain must be verified. |

SendGrid, Mailgun and Postmark are plain HTTPS calls; no SDK is installed.

### Hosted shops: platform add-on or your own provider

On a hosted install each organization chooses, separately for email and for SMS, one of:

- **Platform add-on** (monthly fee, billed in the console). Mail goes out through the platform's transport
  with the platform's fixed From address, your shop name as the display name and your store email as
  Reply-To. The console tells the app which add-ons you have (`addons: ['email','sms']` on the entitlement);
  Settings shows "Included in your plan" or "Add it in your account". Without the add-on, sending is
  unavailable. Each organization is capped per UTC day (`PLATFORM_EMAIL_DAILY_CAP`, default 200;
  `PLATFORM_SMS_DAILY_CAP`, default 100); past the cap a send is `failed` with a clear message.
- **Your own provider.** Enter your credentials (a From address is required). Mail never touches the platform.
- **Not set up.** Sending is unavailable and is never routed through the platform. Invoice, quote,
  purchase order and receipt sends show "Email is not set up for this organization".

Only the platform's own mail (provisioning, passwords) uses the platform transport regardless of these choices.
Standalone installs are unchanged, including the environment fallback.

### Delivery log

**Admin > Messages** lists every send attempt (time, template, recipient, status, and the
provider's message id or the error). Each attempt is one row in the `message_log` table.

Check your local rules on when you may email customers, and keep consent records accordingly.

## Message templates

**Admin > Templates** edits the subject and body of each message, previews it with sample data,
and switches it on or off. With no edit, a built-in default is used. A switched-off template
sends nothing and is recorded in the delivery log as `suppressed`. Variables are written
`{{name}}`; an unknown name renders blank, and values are HTML-escaped in the email version.

| Key | Variables |
|-----|-----------|
| `receipt` | `receipt`, `orderId` (email); `storeName`, `receiptNumber`, `dateTime`, `itemCount`, `total`, `payment` (sms) |
| `gift_card` | `code`, `amount`, `recipientName` |
| `invoice` | `number`, `customerName`, `total`, `dueDate` |
| `quote` | `number`, `customerName`, `total`, `validUntil` |
| `purchase_order` | `number`, `supplierName`, `total` |
| `membership_reminder` | `memberName`, `planName`, `renewalDate` |
| `pickup_ready` | `customerName`, `orderId` |

Only `receipt` is sent today (receipt resend); the others are defined for the features that use them.

### The receipt email

The default receipt email is a designed HTML page (store logo and name, receipt number, date and time in the store's time zone with its abbreviation, items, totals, payment, and the receipt footer, address, phone and email from Settings), sent together with a plain-text version. The logo shows only when a receipt logo is set as an absolute `https://` address. If you edit the `receipt` template, your wording is sent instead, inside the same header and footer. Reset the template to get the designed layout back.

A sample is in [receipt-email-sample.html](receipt-email-sample.html); open it in a browser. To regenerate it, run the receiptHtml unit test in `backend/` with `WRITE_RECEIPT_SAMPLE=1`.

## SMS

Hosted shops choose between the platform add-on, their own Twilio account, or not set up (the HTTP gateway is standalone only);
see the hosted section above. Platform SMS needs `PLATFORM_TWILIO_ACCOUNT_SID`, `PLATFORM_TWILIO_AUTH_TOKEN` and `PLATFORM_TWILIO_FROM` on the server.

Choose the provider under **Admin > Settings > SMS**: Off, Twilio, or an HTTP gateway (any service
that accepts `{"to", "body"}` as JSON with a bearer token). Credentials are stored encrypted, like email.

- **Opt-out, not opt-in.** The texts the app sends (pickup ready, membership reminders, the test) are informational,
  so they go to any number that has not opted out. A number is suppressed only when it is recorded as opted out,
  by a STOP reply or by ticking "Don't send this customer text messages" on the customer form; suppressed texts
  show as `suppressed` in Admin > Messages. Unticking the box on a customer who was opted out records an opt-in
  again. Saving the form without touching the box changes nothing. If marketing texts are ever added they will
  need explicit opt-in. A phone typed at checkout is texted for that sale only; it creates no consent record and no customer.
- **Every text says how to stop.** The app appends " Reply STOP to opt out." to each text unless the body already
  contains "STOP".
- **STOP and START.** Point your Twilio number's incoming-message webhook at
  `https://<your-host>/api/webhooks/twilio` (or the per-store URL shown in Admin > Webhooks). STOP, UNSUBSCRIBE, NO and similar replies opt the number out;
  START opts it back in. Requests are checked against `X-Twilio-Signature` using the auth token.
- **Quiet hours.** Set a start and end time; texts inside the window (in the store time zone, and it may
  cross midnight) are `suppressed`, not delayed.
- **Off** means unavailable: attempts are logged as `failed` with "SMS is off".
- **Test send** goes through the same rules, so it works for any number that has not opted out.

### Text receipts

After a sale, the receipt screen has a **Text receipt** box when SMS is set up (a provider other than Off). It is prefilled with the customer's phone when the sale has one.

- **What is sent.** Only: the store name (first 30 characters), the sale date and time in the store time zone, the receipt number, the item count (a donation line is not counted), the total and the payment type. Never item names, the customer name, card digits, references or the donation note. Example: `Iglesia Cristo Viene Pronto receipt #4B635206, Dec 5 10:30 PM: 15 items, total $28.67, paid Zelle. Thank you!`
- **Editable.** The sms version of the `receipt` template (Admin > Templates) uses `storeName`, `receiptNumber`, `dateTime`, `itemCount`, `total` and `payment`.
- **Always one segment.** The text is converted to the GSM-7 alphabet (curly quotes and dashes become plain ones, accents GSM lacks lose the accent, emoji are dropped) and, with " Reply STOP to opt out.", is kept to 160 characters (`{ } [ ] ~ \ | ^` and the euro sign count as two). If it is too long the store name is shortened first, then "Thank you!" is dropped.
- **Donations of $250 or more** cannot be texted: the screen says "Send this receipt by email: donations of $250 or more need a full acknowledgment".
- **One-time numbers.** A number typed here is used for that text only: no consent record and no customer are created. Opted-out numbers and quiet hours still apply and are reported on screen. Twilio refusals read as `Twilio: <message> (error <code>)`.

Consent rules vary by state and country; check yours.

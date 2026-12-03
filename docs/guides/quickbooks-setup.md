# Connecting QuickBooks Online

Each shop connects its own Intuit developer app to its own QuickBooks company. There is no shared StewardPOS app and no shared callback address: the keys you create belong to you, are stored encrypted for your shop only, and you can delete the app at any time. Once connected, StewardPOS posts each finished business day to QuickBooks as one journal entry. See [accounting.md](./accounting.md) for what goes in the journal.

You need to be an admin of the QuickBooks company and have a free Intuit developer account. Allow about ten minutes.

## 1. Create the Intuit app

1. Sign in at developer.intuit.com and open the Dashboard, then **Create an app**.
2. Choose **QuickBooks Online and Payments**, give it a name (for example "StewardPOS"), and tick the scope **com.intuit.quickbooks.accounting**.
3. Open the app's **Keys and credentials** page. There are two sets: **Development** (sandbox, a fake test company) and **Production** (your real books). Use Development to try it out, then switch to Production keys when you are ready. Production keys need Intuit to approve the app's questionnaire; the page tells you what it needs.

## 2. Paste the keys into StewardPOS

1. In StewardPOS open **Admin > Accounting > QuickBooks Online**.
2. Choose Sandbox or Production to match the keys you copied, paste the **Client ID** and **Client Secret**, and save. The secret is never shown again; leave it blank later to keep the saved one.
3. The screen shows the **Redirect URI** for your shop. It is your own address plus `/api/admin/accounting/qbo/callback`.

## 3. Add the redirect URI to the Intuit app

On the same **Keys and credentials** page, under **Redirect URIs**, choose **Add URI**, paste the exact address StewardPOS showed, and save. It must match character for character, including `https`, with no trailing slash. Sandbox and Production keep separate lists, so add it under the set you are using.

## 4. Connect

Choose **Connect to QuickBooks**, sign in to Intuit, pick the company and allow access. You return to Admin > Accounting, where StewardPOS has already:

- tested the connection and shown your company name,
- read your chart of accounts, and
- filled in an account for each source that did not have one (sales, sales tax, cash and card to Undeposited Funds or a bank account, tips, gift cards, discounts, invoice payments, refunds), whenever your chart has an obvious match. Anything you had already mapped is left alone.

## 5. Check the mapping

Review the mapping on the same screen and change anything that is not right. Every source must have an account before its day can post: a day with an unmapped source is held, shown as failed with the reason, and posts on the next hourly run once you map it. Accounts are stored by their QuickBooks id.

## What happens each day

Once an hour, StewardPOS checks each connected shop. It posts yesterday (in your shop's time zone) as one journal entry numbered `SP-YYYY-MM-DD`. A day already posted is never posted again, and if QuickBooks already holds an entry with that number it is reused rather than duplicated. A day that fails is retried on the next run. Days with no sales post nothing.

## What the errors mean

| Message | What to fix |
|---------|-------------|
| Intuit did not accept the client id or secret | Copy them again from Keys and credentials. Check Sandbox or Production matches the keys you pasted. |
| The redirect URI in your Intuit app does not match ... | Add the exact address shown in StewardPOS to the app's Redirect URIs (step 3), then Connect again. |
| This connect link was already used or has expired | Connect links last ten minutes and work once. Choose Connect again. |
| You declined access in QuickBooks | Choose Connect and allow access. |
| QuickBooks no longer accepts the saved connection | The connection was revoked, or went unused for 100 days. Choose Connect again. |
| N source(s) have no QuickBooks account yet | Map the listed sources. The day posts on the next run. |
| QuickBooks rejected the request: Invalid Reference Id ... | A mapped account was deleted or made inactive in QuickBooks. Map it to a current account. |

## Disconnecting

**Disconnect** in the same screen forgets the keys and tokens in StewardPOS. Entries already posted stay in QuickBooks. To also revoke access, remove the app under Apps in your QuickBooks company or delete it on developer.intuit.com.

## For operators

- The client id and secret and the tokens are encrypted with `CREDENTIALS_KEY`; without that key set they are stored in the clear, as with other payment credentials, and the startup warning says so. They are never written to logs.
- The connect state is a signed value that binds the return to the shop and person who started it and works once, so the callback needs no login and no shared host.
- Journal entries are sent with a request id of `sp-<org>-<date>` (Intuit allows 50 characters, so the dashes are dropped) in addition to the document number check.

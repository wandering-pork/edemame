# Frequently Asked Questions

General questions that apply across Edamame, not specific to one module.

## Why can't I use AI features in Edamame?

The AI features are Edie (the chat), visa eligibility checks, AI task plans and **Suggest extra
tasks**, and passport scanning. When one of them can't run, it tells you why in plain words:

- **"…temporarily unavailable…"**: AI (or just Edie) has been switched off for a while by the
  Edamame team, for example during an outage. Nothing is wrong with your account; try again later.
  In Edie, the chat box is replaced by this notice until it's back.
- **"You've reached … limit. Try again in …"**: you've hit a usage limit (see the next question).
  The message says how long to wait.
- **"The AI service is busy right now…"**: the AI provider is overloaded. Try again in a minute.
- **"I can only help with immigration, study-abroad and Edamame questions…"** (Edie): the message
  was about something Edie doesn't help with, such as homework, test answers, coding, or writing a
  client email for you. See "Why won't Edie write an email to my client?" below.
- **"You've asked several questions Edie can't help with. Try again in 15 minutes."**: after five
  such messages in an hour, Edie pauses for you for 15 minutes.

## Are there limits on how much I can use the AI features?

Yes, to keep the service fast and fair for everyone. Each person can use each AI feature a set
number of times per hour and per day:

| Feature | Per hour | Per day |
|---|---|---|
| Edie messages | 40 | 200 |
| Visa eligibility checks | 20 | 60 |
| AI task plans and **Suggest extra tasks** (counted together) | 20 | 100 |
| Passport scans | 20 | 100 |

The hour and the day are rolling (the last 60 minutes and the last 24 hours), so uses free up
gradually rather than all at once at midnight. In Cloud Storage, your firm also shares a daily AI
allowance across everyone and every feature; if the firm reaches it, the message says so. Using one
feature never uses up another feature's limit. Limits may be adjusted over time.

To see how much you've used, open **Settings → Usage** and look at **AI usage · last 30 days**: uses,
tokens and how often a limit was reached, per feature, plus how many messages Edie declined as off
topic (these count as Edie messages). Firm owners and admins (Cloud Storage) see
the whole firm's totals; everyone else sees their own.

## Why won't Edie write an email to my client?

Edie **advises rather than writes**. It can tell you what a client email, letter, Genuine Student
statement or study plan should cover, and check a draft you paste in against the criteria, but it
won't write those for you, or help with homework, exam or test answers (including IELTS and PTE
essays), coding or anything unrelated to an immigration or study-abroad practice. On a case, the
**Draft cover letter** (to the Department of Home Affairs) and **Draft consultation checklist**
skills are the exceptions. See
[What Edie will and won't help with](edie/getting-started.md#what-edie-will-and-wont-help-with).

Settings → Usage shows how many messages Edie declined in the last 30 days.

## Where is my data stored?

It depends on the storage you chose when you set up your account. **Settings → Storage Mode** shows
which one you're using.

**Cloud Storage:** your clients, cases, tasks and files are kept on Edamame's servers and shared with
your firm. You can open them from any computer by signing in.

**Local Storage:** Edamame doesn't store any case data in the browser — every client, case, task, and
document is saved as a real file inside a folder on your computer that you link when you first set
up the app (see **Settings → Data Storage**). This means you can point Edamame at a folder synced
by Dropbox, OneDrive, or iCloud Drive and use it across multiple machines without a server. If the
app asks you to "reconnect" to your folder, it's just requesting browser permission again — your
data hasn't moved.

## Do I need to be online to use Edamame?

Yes. You need to be online to open Edamame and sign in, for everything in Cloud Storage, and for the
AI features (task plans, passport scanning, eligibility checks and Edie). In Local Storage your
clients, cases and files are read from and saved to your own folder, not sent to our servers, except
for what you send to an AI feature.

## I forgot my password. How do I reset it?

On the sign-in screen, click **Send reset link** next to the password field and enter your email.
You'll get an email with a link that opens a "Set a new password" page — choose a new password
there (at least 12 characters) and you'll be signed in with it right away. If you use two-step
sign-in, you'll be asked for a code first. If the link says it has expired or was already
used, go back to the sign-in screen and request a new one; each link works once.

## How do I turn on two-step sign-in?

Two-step sign-in asks for a code from an app on your phone as well as your password, so a stolen
password isn't enough to open your account. It's optional, and each person turns it on for
themselves.

1. Open **Settings → Account** and click **Turn on** next to **Two-step sign-in**.
2. Scan the QR code with an authenticator app, such as Google Authenticator, Microsoft
   Authenticator or 1Password. If you can't scan it, type in the key shown beside it.
3. Enter the six-digit code the app shows and click **Confirm**.

From then on you enter a code each time you sign in. Click **Add a backup** to set up a second phone
or a password manager. If you lose your only authenticator, contact Edamame support. To turn it off,
click **Remove** next to the authenticator, then **Turn off**.

If a code doesn't work, use the newest one (they change every 30 seconds) and check that your phone
sets its time automatically.

## I lost a laptop or used a shared computer. How do I sign out everywhere?

Open **Settings → Account**, click **Sign out of all devices**, then **Sign out everywhere**. A device
that's open right now can keep working for up to about an hour. **Log out** only signs out the device
you're on.

## I got an error about an email limit / rate limit when signing up, resetting my password, or sending an invite

Edamame's own email sender can only send a small number of emails per hour across the whole
project. If you (or your firm) triggered several sign-ups, password resets, or invite emails in a
short window, you'll see: "We couldn't send the email right now — too many emails were sent
recently. Please try again in about an hour." There's nothing wrong with your account — just wait
and try again. If it happened while an owner or admin was inviting you to a firm, ask them to copy
the invite link instead of resending the email (the invite screen shows a copyable link whenever
the email itself couldn't go out) rather than waiting on another email.

If you see a shorter message like "Please wait a few seconds and try again," that's a different,
much shorter cooldown Supabase applies between individual requests — just retry after a moment.

## I was invited to a firm but sign-up says the email limit was hit

Don't create a brand-new account — use the link from your invite email (or the in-app banner, if
you're already signed in) instead. Creating a separate account with **Create account** doesn't join
you to the firm; it just makes an unrelated personal account.

## How do I sign out?

Click **Log out** in **Settings → Account**, or **Sign Out** at the bottom of the sidebar. This signs
out the device you're on only. To sign out everywhere, see "I lost a laptop or used a shared computer"
above. In Local Storage, signing out doesn't delete or disconnect your folder — signing back in and
reconnecting it restores full access.

## Which browsers are supported?

Local Storage only works in Chrome and Edge, because other browsers can't link a folder on your
computer. Cloud Storage doesn't have that limit.

## What's in Settings?

Open **Settings** at the bottom of the sidebar:

- **Appearance**: light or dark.
- **Data Storage** (Local Storage only): the linked folder, and **Change Folder**.
- **Storage Mode**: switch between Local Storage and Cloud Storage.
- **Firm** (Cloud Storage only): the firm's name, your role and job title, which cases Members can see,
  and leaving the firm.
- **Usage**: what you've used, including AI.
- **Privacy**: what Edamame records about how the app is used, and the switch to turn it off.
- **Account**: log out, sign out of all devices, and two-step sign-in.

Document Types, Visa Types and Stages are on the separate **Configuration** page.

/* =========================================================
   TeleForge — use-case templates and presets
   Settings are templates for each named extension. They are
   saved in the browser and can be downloaded as a JSON file.
   ========================================================= */

const PRESET_CATEGORIES = [
  { id: "support", label: "Support", icon: "loop" },
  { id: "digest", label: "Digest", icon: "sparkles" },
  { id: "focus", label: "Focus", icon: "bell" },
  { id: "moderation", label: "Moderation", icon: "shield" },
  { id: "team", label: "Team", icon: "calendar" },
  { id: "everyday", label: "Everyday", icon: "grid" }
];

const PRESETS = [
  {
    id: "support-triage",
    name: "Customer support triage",
    category: "support",
    icon: "loop",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "3 min",
    tagline: "Sort new tickets, tag them, and route each one to the right person.",
    description: "A front desk for a busy support chat. Loop holds the ticket, Nudge chases the ones waiting on a customer, and Tally collects the details you need before a reply.",
    extensions: ["loop", "nudge", "tally"],
    settings: [
      {
        app: "loop",
        items: [
          { key: "Default status", value: "Open" },
          { key: "Triage tags", value: "billing · bug · account · feature request" },
          { key: "Tag rule: billing", value: "Match invoice, refund, charge, or payment" },
          { key: "Tag rule: bug", value: "Match error, broken, crash, or not working" },
          { key: "Quick replies", value: "Got it — checking now · Can you send a screenshot? · Fixed and live · Sent to the team" },
          { key: "Sort order", value: "Oldest waiting first" }
        ]
      },
      {
        app: "nudge",
        items: [
          { key: "Waiting-on-customer follow-up", value: "After 2 days with no reply" },
          { key: "Snooze default", value: "1 hour" },
          { key: "Quiet hours", value: "18:00 to 09:00, local time" }
        ]
      },
      {
        app: "tally",
        items: [
          { key: "Intake form title", value: "New support request" },
          { key: "Required fields", value: "Telegram username · What happened" },
          { key: "Optional fields", value: "Order or invoice number · Screenshot link" },
          { key: "Close form", value: "After 48 hours" }
        ]
      }
    ]
  },

  {
    id: "escalation-watch",
    name: "Escalation watch",
    category: "support",
    icon: "bolt",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "3 min",
    tagline: "Catch the tickets and alerts that cannot wait for the morning.",
    description: "For small on-call teams. Loop marks urgent reports, Relay keeps only the alerts that matter, and Nudge repeats the follow-up until the ticket is closed.",
    extensions: ["loop", "relay", "nudge"],
    settings: [
      {
        app: "loop",
        items: [
          { key: "Escalation tag", value: "escalate" },
          { key: "Tag rule: escalate", value: "Match urgent, down, outage, locked out, or refund today" },
          { key: "Quick replies", value: "We are on it now · This is escalated to the on-call engineer · Update in 30 minutes" },
          { key: "Status for escalated tickets", value: "Open" }
        ]
      },
      {
        app: "relay",
        items: [
          { key: "Alert filter", value: "Deploy failures and failing checks only" },
          { key: "Mute", value: "Feature-branch pushes and nightly builds" },
          { key: "Group alerts", value: "One card per repo each hour" },
          { key: "Snooze", value: "15 minutes" }
        ]
      },
      {
        app: "nudge",
        items: [
          { key: "Follow-up on escalate tag", value: "After 30 minutes" },
          { key: "Repeat until status is Closed", value: "Every 1 hour" },
          { key: "Escalation summary", value: "End of day at 17:30" },
          { key: "Quiet hours", value: "Only urgent keywords interrupt" }
        ]
      }
    ]
  },

  {
    id: "channel-digest",
    name: "Channel digest rules",
    category: "digest",
    icon: "sparkles",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "2 min",
    tagline: "Turn a busy channel into one short, calm daily digest.",
    description: "Rules for Polaris AI that keep a digest short and useful, plus a Nudge reminder so it goes out at the same time each workday.",
    extensions: ["polaris", "nudge"],
    settings: [
      {
        app: "polaris",
        items: [
          { key: "How to run", value: "Select the last 24 hours of messages, then send /brief" },
          { key: "Output", value: "5 bullets, then Decisions and Dates" },
          { key: "Include", value: "Links, numbers, and names" },
          { key: "Skip", value: "Forwarded ads, giveaways, and memes" },
          { key: "Tone", value: "Neutral, no emojis" },
          { key: "Heading", value: "Daily digest — {date}" }
        ]
      },
      {
        app: "nudge",
        items: [
          { key: "Reminder", value: "Weekdays at 08:45 — Run the channel digest" },
          { key: "Quiet hours", value: "18:00 to 09:00" },
          { key: "Snooze default", value: "15 minutes" }
        ]
      }
    ]
  },

  {
    id: "bilingual-digest",
    name: "Bilingual digest desk",
    category: "digest",
    icon: "globe",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "3 min",
    tagline: "Give a two-language community one weekly digest, in both languages.",
    description: "A weekly summary for communities where members read different languages. Polaris shortens the week, and Lingo keeps both language versions close to the original.",
    extensions: ["polaris", "lingo"],
    settings: [
      {
        app: "polaris",
        items: [
          { key: "How to run", value: "Select the last 7 days of messages, then send /brief" },
          { key: "Output", value: "6 bullets, then Decisions and Links" },
          { key: "Skip", value: "Forwarded ads, giveaways, and duplicate posts" },
          { key: "Length", value: "140 words or fewer" }
        ]
      },
      {
        app: "lingo",
        items: [
          { key: "Languages", value: "English and Spanish" },
          { key: "Tone", value: "Formal" },
          { key: "Keep", value: "Names, links, and numbers unchanged" },
          { key: "Show original", value: "On" },
          { key: "Scope", value: "Last 20 messages in the thread" }
        ]
      }
    ]
  },

  {
    id: "focus-mode",
    name: "Focus & incognito mode",
    category: "focus",
    icon: "bell",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "4 min",
    tagline: "Heads-down hours, fewer pings, and a low profile in busy chats.",
    description: "A quiet mode for deep work. Nudge holds non-urgent pings, Dayline keeps meetings inside a short window, and the checklist shows which Telegram privacy settings to change by hand. This preset does not hide your read receipts or online status by itself.",
    extensions: ["nudge", "dayline"],
    settings: [
      {
        app: "nudge",
        items: [
          { key: "Quiet hours", value: "18:00 to 09:00, weekdays and weekends" },
          { key: "Only interrupt for", value: "urgent, blocker, invoice, today" },
          { key: "Snooze default", value: "1 hour" },
          { key: "Daily check-in", value: "16:30 — what is still open" },
          { key: "Low-priority pings", value: "Hold until the next check-in" }
        ]
      },
      {
        app: "dayline",
        items: [
          { key: "Meeting window", value: "Tuesday to Thursday, 10:00 to 16:00" },
          { key: "Default length", value: "25 minutes" },
          { key: "Buffer between meetings", value: "10 minutes" },
          { key: "Friday", value: "No new meeting slots" },
          { key: "Max meetings per day", value: "2" }
        ]
      }
    ],
    manual: [
      {
        label: "Telegram privacy and notifications (do by hand)",
        note: "Change these yourself in Telegram Settings → Privacy and Security, and in Notifications. This preset cannot change them for you. On Telegram, turning off read receipts also stops you from seeing other people’s reads.",
        items: [
          { key: "Last seen & online", value: "Nobody, or My contacts" },
          { key: "Read receipts", value: "Turn off for a low profile" },
          { key: "Profile photo", value: "My contacts" },
          { key: "Calls", value: "My contacts" },
          { key: "Notification previews", value: "Off for private chats" }
        ]
      }
    ]
  },

  {
    id: "moderation-macros",
    name: "Moderation macros",
    category: "moderation",
    icon: "shield",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "1 min",
    tagline: "Ready-to-paste replies for warnings, mutes, locks, reports, and appeals.",
    description: "A macro pack for human moderators. Apply it to save the pack and copy every macro at once, or copy and download the pack for your team notes. No extension is needed.",
    extensions: [],
    settings: [],
    tips: [
      "Replace {name}, {time}, {reason}, {rules}, {decision}, and {link} before you send.",
      "Name the rule, not the person. Keep the tone calm and short.",
      "Log every mute and ban in your moderator notes with the time and the reason."
    ],
    macros: [
      { name: "First warning", text: "Hi {name}, please keep this chat friendly. Rule: no personal attacks. This is a first warning; the next step is a short mute." },
      { name: "Mute notice", text: "{name} has been muted for {time} for {reason}. Rules: {link}. The mute lifts on its own." },
      { name: "Thread lock", text: "This thread is locked while a moderator reviews the reports. Please continue related talk in the main chat." },
      { name: "Report received", text: "Thanks for the report. A moderator will review it. Please do not reply to the reported message." },
      { name: "Appeal reply", text: "We reviewed your appeal. Decision: {decision}. You can read the full rules here: {link}." },
      { name: "Rules reminder", text: "Quick reminder of the group rules: {rules}. Thanks for keeping the chat useful." },
      { name: "Spam cleanup", text: "Removed a few spam posts. Please do not click links from unknown accounts. Report them instead." }
    ]
  },

  {
    id: "standup-loop",
    name: "Standup & follow-up loop",
    category: "team",
    icon: "calendar",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "4 min",
    tagline: "A short daily standup, with reminders that chase blockers for you.",
    description: "A light rhythm for a small team. Dayline holds the standup card, Nudge follows up on blockers, and Relay keeps review requests visible without noisy pushes.",
    extensions: ["dayline", "nudge", "relay"],
    settings: [
      {
        app: "dayline",
        items: [
          { key: "Standup slot", value: "Weekdays at 09:30, 15 minutes" },
          { key: "Agenda template", value: "Yesterday · Today · Blockers" },
          { key: "Guests", value: "Your team chat" },
          { key: "Notes", value: "Keep on the meeting card" }
        ]
      },
      {
        app: "nudge",
        items: [
          { key: "Standup reminder", value: "Weekdays at 09:15" },
          { key: "Blocker follow-up", value: "After 4 hours" },
          { key: "Weekly review", value: "Friday at 15:00 — waiting-on-you list" },
          { key: "Quiet hours", value: "18:00 to 09:00" }
        ]
      },
      {
        app: "relay",
        items: [
          { key: "Alerts", value: "Review requests and failing checks" },
          { key: "Mute", value: "Feature-branch pushes" },
          { key: "Group by repo", value: "One card per hour" },
          { key: "Working hours only", value: "09:00 to 18:00" }
        ]
      }
    ]
  },

  {
    id: "launch-watch",
    name: "Launch day watch",
    category: "team",
    icon: "terminal",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "5 min",
    tagline: "Watch the launch chat, deploys, and customer reports from one screen.",
    description: "A kit for release day. Relay filters deploy alerts, Polaris briefs the launch channel, and Loop tags customer reports so nothing gets lost in the rush.",
    extensions: ["relay", "polaris", "loop"],
    settings: [
      {
        app: "relay",
        items: [
          { key: "Watch", value: "Deploy failures and failed checks on the release branch" },
          { key: "Mute", value: "Nightly builds and docs-only changes" },
          { key: "Group", value: "One alert card per repo each hour" },
          { key: "Quick action", value: "Open logs" }
        ]
      },
      {
        app: "polaris",
        items: [
          { key: "How to run", value: "Select the last 50 launch-channel messages, then send /brief" },
          { key: "Focus", value: "Decisions, blockers, and customer reports" },
          { key: "Skip", value: "Bot status posts and repeated links" },
          { key: "Output", value: "4 bullets, then Owners and Next steps" }
        ]
      },
      {
        app: "loop",
        items: [
          { key: "Triage tag", value: "launch" },
          { key: "Tag rule: launch", value: "Match launch, rollout, broken, or rollback" },
          { key: "Quick replies", value: "We are on it — rolling back · Fix is live · Can you retry now?" },
          { key: "Waiting-on-customer follow-up", value: "After 1 day" }
        ]
      }
    ]
  },

  {
    id: "trip-kit",
    name: "Group trip kit",
    category: "everyday",
    icon: "plane",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "3 min",
    tagline: "Pick the dates, plan the trip, and split the costs without a spreadsheet.",
    description: "Everything a group chat needs for a shared trip. Tally picks the week, Passport keeps the plan and check-ins, and Folio tracks the shared fund.",
    extensions: ["tally", "passport", "folio"],
    settings: [
      {
        app: "tally",
        items: [
          { key: "Poll title", value: "Pick the trip week" },
          { key: "Options", value: "3 date ranges, with times" },
          { key: "Close after", value: "48 hours" },
          { key: "Who can vote", value: "One vote per person" }
        ]
      },
      {
        app: "passport",
        items: [
          { key: "Trip plan", value: "Dates, flights, stays, and crew list" },
          { key: "Crew check-in", value: "When each person arrives" },
          { key: "Reminders", value: "7 days and 1 day before the trip" },
          { key: "Booking images", value: "Delete after saving the plan" }
        ]
      },
      {
        app: "folio",
        items: [
          { key: "Shared balance name", value: "Trip fund" },
          { key: "Currency", value: "Your home currency" },
          { key: "Add receipts", value: "On the go, in the trip chat" },
          { key: "Reminder", value: "After 3 days with an open balance" },
          { key: "Settle up", value: "Sunday evening" }
        ]
      }
    ]
  },

  {
    id: "creator-kit",
    name: "Creator brand kit",
    category: "everyday",
    icon: "pen",
    version: "1.0",
    updated: "Dec 2026",
    setupTime: "3 min",
    tagline: "Keep every post on-brand and in each audience’s language.",
    description: "A small studio setup for people who post from their phone. Lumen keeps colors and templates, Lingo keeps both languages close to the original, and Nudge holds the posting rhythm.",
    extensions: ["lumen", "lingo", "nudge"],
    settings: [
      {
        app: "lumen",
        items: [
          { key: "Saved brand colors", value: "Your 2 main colors and 1 accent" },
          { key: "Saved fonts", value: "1 heading and 1 body font" },
          { key: "Default template", value: "Social post, square" },
          { key: "Export size", value: "2x" },
          { key: "Logo variants", value: "Light and dark" }
        ]
      },
      {
        app: "lingo",
        items: [
          { key: "Languages", value: "English and Spanish" },
          { key: "Tone", value: "Casual" },
          { key: "Keep", value: "Names, links, and hashtags" },
          { key: "Show original", value: "On" }
        ]
      },
      {
        app: "nudge",
        items: [
          { key: "Posting reminders", value: "Monday, Wednesday, Friday at 10:00" },
          { key: "Waiting-on-you review", value: "Friday at 16:00" },
          { key: "Quiet hours", value: "18:00 to 09:00" }
        ]
      }
    ]
  }
];

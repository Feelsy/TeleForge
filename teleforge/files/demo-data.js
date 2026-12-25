/* =========================================================
   TeleForge — interactive feature demos for the built-in listings
   Each tab is a short chat scene. Widgets and side panels let the
   visitor try the feature without sending real messages.
   ========================================================= */

const DEMO_SCENES = {
  polaris: {
    tabs: [
      {
        label: "Summarize thread",
        prompt: "Summarize this thread before my 2pm.",
        typing: "Polaris is reading 128 messages…",
        intro: "Here’s the short version:",
        items: ["Design is approved", "Launch moves to Friday", "You own the announcement"],
        note: "The thread stays in view. Open the side panel to filter the brief.",
        widget: {
          type: "choices",
          title: "Ask a follow-up",
          hint: "Tap a question to see the answer.",
          options: [
            { id: "draft", label: "Draft a reply", result: "“Thanks all — design is approved, and launch stays on Friday. I’ll post the announcement at 10:00.”" },
            { id: "short", label: "Make it shorter", result: "One line: “Approved. Friday. You announce.”" },
            { id: "owner", label: "Who owns launch?", result: "You own the announcement. Maya owns the final design files." }
          ]
        }
      },
      {
        label: "Draft a reply",
        prompt: "Draft a short reply for the group.",
        typing: "Polaris is matching your tone…",
        intro: "Ready to send:",
        items: ["Thanks all — design is approved.", "Let’s keep Friday for launch.", "I’ll post the announcement at 10:00."],
        note: "Edit any line, then tap send in the real chat."
      },
      {
        label: "Find decisions",
        prompt: "What was decided, and who owns it?",
        typing: "Polaris is grouping decisions and owners…",
        intro: "Two decisions and three action items:",
        items: [
          { title: "Design approved", text: "Maya shared the final screens. Scope is locked." },
          { title: "Launch on Friday", text: "The group agreed to keep the date." }
        ],
        widget: {
          type: "checklist",
          title: "Action items",
          progress: "done",
          hint: "Tap to tick off a task.",
          items: [
            { id: "post", label: "Post the launch announcement", meta: "You · Friday 10:00", done: false },
            { id: "files", label: "Upload final design files", meta: "Maya · done", done: true },
            { id: "sync", label: "Hold a 14:00 launch check", meta: "Today · 14:00", done: false }
          ]
        }
      }
    ],
    quick: [
      { label: "Make it shorter", prompt: "Make the brief shorter.", typing: "Polaris is cutting it down…", intro: "One-line version:", items: ["Design is approved. Launch is Friday. You own the post."] },
      { label: "Add a follow-up", prompt: "Ask when the final files are due.", typing: "Polaris is checking the thread…", intro: "Maya said:", items: ["“Final files land Thursday by 17:00.”", "That leaves Friday morning for the announcement."] },
      { label: "Write a formal reply", prompt: "Write a formal version.", typing: "Polaris is writing a formal draft…", intro: "Formal draft:", items: ["Thank you, everyone.", "The design is approved and launch remains on Friday.", "I will share the announcement on Friday morning."] }
    ],
    panel: {
      kicker: "Polaris side panel",
      title: "Thread brief",
      subtitle: "Pinned beside the chat. Filter the thread without scrolling.",
      filters: [{ id: "all", label: "All" }, { id: "decision", label: "Decisions" }, { id: "date", label: "Dates" }, { id: "owner", label: "Owners" }],
      items: [
        { tag: "decision", title: "Design approved", text: "Final screens shared by Maya. No more changes.", meta: "Maya · 09:12" },
        { tag: "date", title: "Launch moves to Friday", text: "The group agreed on the new launch date.", meta: "Today · 09:18" },
        { tag: "owner", title: "You own the announcement", text: "Post goes out Friday morning at 10:00.", meta: "You" },
        { tag: "decision", title: "Scope is locked", text: "No new features before launch.", meta: "Maya · 09:20" },
        { tag: "date", title: "Launch check at 14:00", text: "Quick sync before the end of the day.", meta: "Today · 14:00" }
      ],
      empty: "No lines match this filter."
    }
  },

  dayline: {
    tabs: [
      {
        label: "Find a time",
        prompt: "Find 30 minutes for the launch review.",
        typing: "Dayline is checking three calendars…",
        intro: "Three slots work for everyone:",
        items: ["Tue 10:00 – 10:30", "Wed 14:00 – 14:30", "Thu 09:30 – 10:00"],
        note: "Pick a slot below. Dayline sends the invites and reminders for you.",
        widget: {
          type: "choices",
          title: "Book a slot",
          hint: "Tap a time to book it for the group.",
          options: [
            { id: "tue", label: "Tue 10:00 – 10:30", meta: "4 people free", result: "Booked Tue 10:00 – 10:30. Invites sent to 4 people." },
            { id: "wed", label: "Wed 14:00 – 14:30", meta: "4 people free", result: "Booked Wed 14:00 – 14:30. One person joins online." },
            { id: "thu", label: "Thu 09:30 – 10:00", meta: "3 people free", result: "Booked Thu 09:30 – 10:00. Priya joins 5 minutes late." }
          ]
        }
      },
      {
        label: "Shared agenda",
        prompt: "Add an agenda for the launch review.",
        typing: "Dayline is building the agenda card…",
        intro: "Agenda saved on the meeting card:",
        items: [{ title: "Launch date check", text: "Confirm Friday and the go or no-go rule." }, { title: "Open risks", text: "Owner and fix for each open item." }, { title: "Hand-offs", text: "Who posts the announcement and when." }],
        widget: {
          type: "checklist",
          title: "Agenda items",
          progress: "covered",
          hint: "Tap an item to mark it covered in the meeting.",
          items: [
            { id: "date", label: "Launch date check", meta: "5 min", done: false },
            { id: "risks", label: "Open risks", meta: "10 min", done: false },
            { id: "handoff", label: "Hand-offs", meta: "10 min", done: false }
          ]
        }
      },
      {
        label: "Reminders",
        prompt: "Remind the team 15 minutes before.",
        typing: "Dayline is setting reminders…",
        intro: "Reminders set for the meeting:",
        items: ["15 min before — group nudge with the agenda", "At start — agenda card with notes", "After — recap and open actions"],
        note: "Everyone gets a nudge in the chat, not a separate app alert."
      }
    ],
    quick: [
      { label: "Pick Tuesday", prompt: "Book Tue 10:00.", typing: "Dayline is booking…", intro: "Booked. Invites sent:", items: ["Tue 10:00 – 10:30", "Maya, Jon, Sam, and you", "Reminder 15 minutes before"] },
      { label: "Move to Wednesday", prompt: "Move the launch review to Wednesday at 14:00.", typing: "Dayline is checking calendars again…", intro: "Moved. Everyone was told:", items: ["Wed 14:00 – 14:30", "The old invite and reminder were updated", "No new message needed from you"] },
      { label: "Add a topic", prompt: "Add pricing sign-off to the agenda.", typing: "Dayline is updating the card…", intro: "Added as item 4:", items: ["Pricing sign-off — owner Priya, 5 min"] }
    ],
    panel: {
      kicker: "Dayline side panel",
      title: "Team calendar",
      subtitle: "The week at a glance, pinned beside the chat.",
      filters: [{ id: "all", label: "All" }, { id: "meeting", label: "Meetings" }, { id: "reminder", label: "Reminders" }, { id: "agenda", label: "Agenda" }],
      items: [
        { tag: "meeting", title: "Launch review", text: "Wed 14:00 – 14:30 · 4 people", meta: "Organised by you" },
        { tag: "agenda", title: "Pricing sign-off", text: "Added to the launch review agenda.", meta: "Priya · 5 min" },
        { tag: "reminder", title: "Nudge 15 minutes before", text: "Sent to the group with the agenda card.", meta: "Wed 13:45" },
        { tag: "meeting", title: "Design sync", text: "Thu 09:30 – 10:00 · 3 people", meta: "Maya" },
        { tag: "agenda", title: "Open risks", text: "Owner and fix for each open item.", meta: "Launch review" }
      ],
      empty: "Nothing in this view."
    }
  },

  folio: {
    tabs: [
      {
        label: "Split a receipt",
        prompt: "Split this €84 dinner between the four of us.",
        typing: "Folio is reading the receipt…",
        intro: "Here’s who owes what:",
        items: ["You — €21.00", "Maya — €21.00 (paid)", "Jon — €21.00", "Sam — €21.00"],
        note: "Tap the checklist to mark a payment. Balances update for the group.",
        widget: {
          type: "checklist",
          title: "Payments",
          progress: "paid",
          hint: "Tap a name when they pay.",
          items: [
            { id: "you", label: "You — €21.00", meta: "Paid for the table", done: false },
            { id: "maya", label: "Maya — €21.00", meta: "Paid", done: true },
            { id: "jon", label: "Jon — €21.00", meta: "Open", done: false },
            { id: "sam", label: "Sam — €21.00", meta: "Open", done: false }
          ]
        }
      },
      {
        label: "Who owes?",
        prompt: "Who still owes money in this group?",
        typing: "Folio is adding up open balances…",
        intro: "Open balances in this group:",
        items: ["Jon — €21.00 from dinner", "Sam — €21.00 from dinner", "Maya — settled up"],
        note: "The group card updates as soon as someone pays."
      },
      {
        label: "Send reminders",
        prompt: "Send a polite reminder to Jon and Sam.",
        typing: "Folio is writing a friendly nudge…",
        intro: "Reminders scheduled:",
        items: ["Jon — reminder at 18:00 · “Still open from dinner: €21.00”", "Sam — reminder at 18:00 · “Still open from dinner: €21.00”", "No second message within 24 hours"]
      }
    ],
    quick: [
      { label: "Mark Jon as paid", prompt: "Jon just paid me.", typing: "Folio is updating the balances…", intro: "Updated. Paid so far:", items: ["Jon — €21.00 (paid)", "Maya — €21.00 (paid)", "Still open: Sam — €21.00"] },
      { label: "Split only the food", prompt: "Split only the food, not the drinks.", typing: "Folio is recalculating…", intro: "New split from the receipt:", items: ["Food €64 · split 4 ways — €16.00 each", "Drinks €20 · split 2 ways — €10.00 each", "Sam’s total — €16.00"] },
      { label: "Send a reminder now", prompt: "Remind Sam now.", typing: "Folio is sending the reminder…", intro: "Reminder sent:", items: ["“Hi Sam — just a small reminder about €21.00 from dinner. No rush!”", "Folio will not send another one today."] }
    ],
    panel: {
      kicker: "Folio side panel",
      title: "Group balances",
      subtitle: "A shared ledger for trips, dinners, and house costs.",
      filters: [{ id: "all", label: "All" }, { id: "owe", label: "Still owes" }, { id: "paid", label: "Paid" }],
      items: [
        { tag: "paid", title: "Maya paid €21.00", text: "Dinner at Casa Nova · 4 people", meta: "Today" },
        { tag: "owe", title: "Jon owes €21.00", text: "Dinner at Casa Nova · reminder at 18:00", meta: "Open" },
        { tag: "owe", title: "Sam owes €21.00", text: "Dinner at Casa Nova · reminder at 18:00", meta: "Open" },
        { tag: "owed", title: "You are owed €42.00", text: "You paid the bill for four.", meta: "Group total" }
      ],
      empty: "No balances match this filter."
    }
  },

  lumen: {
    tabs: [
      {
        label: "Launch post",
        prompt: "Make a launch post in our brand colors.",
        typing: "Lumen is applying your brand kit…",
        intro: "Two options are ready:",
        items: [{ title: "Option A", text: "Bold headline on sky blue, 1080 × 1080." }, { title: "Option B", text: "Product photo with a soft gradient, 1080 × 1080." }],
        note: "Pick a direction below. Lumen redraws it in the chat.",
        widget: {
          type: "choices",
          title: "Pick a direction",
          hint: "Tap a style to apply it.",
          options: [
            { id: "bold", label: "Bold headline", meta: "Sky blue background", result: "Style applied: bold headline, sky blue background, logo top left." },
            { id: "soft", label: "Soft gradient", meta: "Photo first", result: "Style applied: product photo with a soft cream gradient." },
            { id: "night", label: "Night mode", meta: "Deep ink background", result: "Style applied: deep ink background with a bright coral headline." }
          ]
        }
      },
      {
        label: "Resize for stories",
        prompt: "Resize option A for stories.",
        typing: "Lumen is resizing and checking safe zones…",
        intro: "Resized and safe zones checked:",
        items: ["1080 × 1920 — story", "Logo moved to the top safe area", "Headline kept clear of the reply box"],
        widget: {
          type: "choices",
          title: "Change the size",
          hint: "Try another export size.",
          options: [
            { id: "story", label: "Story · 1080 × 1920", result: "Story version ready. Safe zones checked." },
            { id: "square", label: "Square · 1080 × 1080", result: "Square version ready for the feed." },
            { id: "wide", label: "Banner · 1600 × 900", result: "Banner version ready for the channel header." }
          ]
        }
      },
      {
        label: "New direction",
        prompt: "Make it warmer and less corporate.",
        typing: "Lumen is revising the design…",
        intro: "Revised direction:",
        items: ["Cream background with a coral headline", "Softer product shadow", "Same brand font and logo lock-up"],
        note: "The logo, colors, and font still follow your brand kit."
      }
    ],
    quick: [
      { label: "Swap the background", prompt: "Swap the background to sand.", typing: "Lumen is repainting…", intro: "New version ready:", items: ["Sand background (#F4EBDD)", "Headline contrast checked", "Logo and font unchanged"] },
      { label: "Darker headline", prompt: "Use a darker headline.", typing: "Lumen is editing the text layer…", intro: "Updated:", items: ["Headline switched to deep ink", "Reads clearly on the light background", "Same size and position"] },
      { label: "Export as story", prompt: "Export this as a story.", typing: "Lumen is exporting…", intro: "Export ready:", items: ["1080 × 1920 PNG", "Safe zones checked for the reply box", "Tap the image to save it"] }
    ],
    panel: {
      kicker: "Lumen side panel",
      title: "Brand kit",
      subtitle: "Every image follows these saved styles.",
      filters: [{ id: "all", label: "All" }, { id: "color", label: "Colors" }, { id: "font", label: "Fonts" }, { id: "logo", label: "Logos" }],
      items: [
        { tag: "color", title: "Sky blue", text: "Primary background color.", meta: "#35B7EE" },
        { tag: "color", title: "Deep ink", text: "Headline and body text.", meta: "#0C1B2C" },
        { tag: "font", title: "Manrope ExtraBold", text: "Headlines and big numbers.", meta: "Headline font" },
        { tag: "font", title: "Manrope Medium", text: "Captions and fine print.", meta: "Body font" },
        { tag: "logo", title: "Logo top left", text: "16 px from the top and left edges.", meta: "Primary lock-up" }
      ],
      empty: "Nothing in this view."
    }
  },

  tally: {
    tabs: [
      {
        label: "Create a poll",
        prompt: "Poll: which day works for the team offsite?",
        typing: "Tally is building the poll card…",
        intro: "Poll posted in the group. Tap to vote:",
        items: [{ title: "Thursday", text: "3 votes so far" }, { title: "Friday", text: "5 votes so far" }, { title: "Next Monday", text: "1 vote so far" }],
        note: "Every vote updates the same card, so nobody scrolls for results.",
        widget: {
          type: "choices",
          title: "Cast a vote",
          hint: "Tap an option to add your vote.",
          options: [
            { id: "thu", label: "Thursday", votes: 3 },
            { id: "fri", label: "Friday", votes: 5 },
            { id: "mon", label: "Next Monday", votes: 1 }
          ]
        }
      },
      {
        label: "Sign-up sheet",
        prompt: "/signup Saturday picnic — salad, drinks, dessert, plates",
        typing: "Tally is making the sign-up sheet…",
        intro: "Sign-up sheet ready. Tap to claim a slot:",
        items: ["Salad — Maya", "Drinks — open", "Dessert — open", "Plates — open"],
        widget: {
          type: "checklist",
          title: "Picnic slots",
          progress: "filled",
          hint: "Tap a slot to claim it or give it back.",
          items: [
            { id: "salad", label: "Salad", meta: "Maya", done: true },
            { id: "drinks", label: "Drinks", meta: "Open", done: false },
            { id: "dessert", label: "Dessert", meta: "Open", done: false },
            { id: "plates", label: "Plates", meta: "Open", done: false }
          ]
        }
      },
      {
        label: "Live results",
        prompt: "Show the live results.",
        typing: "Tally is updating the results card…",
        intro: "The same card now shows:",
        items: ["Friday leads with 5 votes", "9 people voted so far", "Export the list or close the poll"],
        note: "No new messages. Tally edits its own card in place."
      }
    ],
    quick: [
      { label: "Vote Friday", prompt: "I vote for Friday.", typing: "Tally is counting your vote…", intro: "Vote counted:", items: ["Friday — 6 votes", "9 people voted so far", "Friday now leads by 3 votes"] },
      { label: "Add a slot", prompt: "Add ‘ice’ to the sign-up sheet.", typing: "Tally is editing the card…", intro: "Slot added and the card updated:", items: ["Ice — open", "5 slots in total", "Tap Ice to claim it"] },
      { label: "Close the poll", prompt: "Close the poll and share the result.", typing: "Tally is closing the poll…", intro: "Poll closed:", items: ["Winner — Friday with 6 votes", "9 people voted", "Results stay pinned in the group"] }
    ],
    panel: {
      kicker: "Tally side panel",
      title: "Live results",
      subtitle: "Polls and sign-up sheets from this chat, in one place.",
      filters: [{ id: "all", label: "All" }, { id: "poll", label: "Polls" }, { id: "signup", label: "Sign-ups" }],
      items: [
        { tag: "poll", title: "Offsite day", text: "Friday leads with 5 votes. 9 people voted.", meta: "Open · closes at 17:00" },
        { tag: "signup", title: "Saturday picnic", text: "1 of 4 slots filled. Salad is taken.", meta: "Maya claimed a slot" },
        { tag: "poll", title: "Demo time", text: "14:00 leads with 4 votes.", meta: "Closed" },
        { tag: "signup", title: "Friday rota", text: "3 of 6 shifts filled.", meta: "Open" }
      ],
      empty: "Nothing in this view."
    }
  },

  echo: {
    tabs: [
      {
        label: "Add to queue",
        prompt: "Add this one to the party queue. Any good follow-ups?",
        typing: "Echo is reading the track link…",
        intro: "Added to the queue at #3. Two tracks fit the same mood:",
        items: ["1. Midnight City — M83", "2. Instant Crush — Daft Punk", "3. Your pick — up next"],
        note: "Tap a track to upvote it. The queue order changes right here.",
        widget: {
          type: "choices",
          title: "Upvote the next track",
          hint: "Tap a track to add your vote.",
          options: [
            { id: "midnight", label: "Midnight City — M83", votes: 4 },
            { id: "crush", label: "Instant Crush — Daft Punk", votes: 2 },
            { id: "skip", label: "Skip both", votes: 1 }
          ]
        }
      },
      {
        label: "Group vote",
        prompt: "Start a vote for the next track.",
        typing: "Echo is opening a 2-minute vote…",
        intro: "Vote open for 2 minutes:",
        items: ["Midnight City — 4 votes", "Instant Crush — 2 votes", "Skip both — 1 vote"],
        note: "The winner moves to #1 when the timer ends.",
        widget: {
          type: "choices",
          title: "Add your vote",
          hint: "Tap one option to vote.",
          options: [
            { id: "midnight", label: "Midnight City", votes: 4 },
            { id: "crush", label: "Instant Crush", votes: 2 },
            { id: "skip", label: "Skip both", votes: 1 }
          ]
        }
      },
      {
        label: "Find a track",
        prompt: "Find the song that goes ‘bright lights, big city’.",
        typing: "Echo is matching the lyric…",
        intro: "Best match:",
        items: [{ title: "Bright Lights — The Echoes", text: "Matches the lyric and the tempo of the queue." }, { title: "Added to the queue at #4", text: "Echo kept the running order for the group." }]
      }
    ],
    quick: [
      { label: "Upvote track 2", prompt: "Upvote track 2.", typing: "Echo is moving the track…", intro: "Queue updated:", items: ["Instant Crush now has 3 votes", "Still 2 votes behind Midnight City", "Voting stays open for 90 seconds"] },
      { label: "Skip this track", prompt: "Skip this track.", typing: "Echo is finding the next pick…", intro: "Skipped. Up next:", items: ["1. Instant Crush — Daft Punk", "2. Midnight City — M83", "Echo starts playing in 3 seconds"] },
      { label: "Play next", prompt: "Put my pick on next.", typing: "Echo is updating the order…", intro: "Moved to #1:", items: ["1. Your pick — up next", "2. Midnight City — M83", "3. Instant Crush — Daft Punk"] }
    ],
    panel: {
      kicker: "Echo side panel",
      title: "Party queue",
      subtitle: "The group queue and votes, pinned in the chat.",
      filters: [{ id: "all", label: "All" }, { id: "upnext", label: "Up next" }, { id: "voted", label: "Voting" }, { id: "played", label: "Played" }],
      items: [
        { tag: "voted", title: "Midnight City — M83", text: "Leads with 4 votes.", meta: "In the vote" },
        { tag: "voted", title: "Instant Crush — Daft Punk", text: "2 votes. Tap the card to upvote.", meta: "In the vote" },
        { tag: "upnext", title: "Your pick", text: "Queued at #3 and ready to play.", meta: "Added by you" },
        { tag: "played", title: "Electric Feel — MGMT", text: "Played 6 minutes ago.", meta: "Finished" },
        { tag: "upnext", title: "Bright Lights — The Echoes", text: "Found from a lyric and queued at #4.", meta: "Added by Echo" }
      ],
      empty: "Nothing in this view."
    }
  },

  passport: {
    tabs: [
      {
        label: "Add a booking",
        prompt: "Add my flight to the Lisbon trip: TP 1043, Fri 09:20.",
        typing: "Passport is reading the booking…",
        intro: "Added to Lisbon · 12–16 March:",
        items: ["Fri 09:20 — Flight TP 1043, gate opens 08:00", "Sat 19:30 — Dinner at Bairro do Avillez", "Mon 11:00 — Hotel check-out"],
        note: "Tap the checklist to finish the trip prep.",
        widget: {
          type: "checklist",
          title: "Before you fly",
          progress: "ready",
          hint: "Tap to tick off a task.",
          items: [
            { id: "checkin", label: "Check in online for TP 1043", meta: "Opens Thu 09:20", done: false },
            { id: "hotel", label: "Confirm the hotel late check-out", meta: "Mon 11:00", done: true },
            { id: "dinner", label: "Tell Maya about Saturday dinner", meta: "Sat 19:30", done: false }
          ]
        }
      },
      {
        label: "Share the plan",
        prompt: "Share the plan with Maya.",
        typing: "Passport is preparing the shared trip…",
        intro: "Maya now sees the same timeline:",
        items: ["Times shown in her local zone", "Flight and dinner on one shared card", "Countdown pinned in the chat"],
        note: "Only people you invite can open the trip."
      },
      {
        label: "Countdown",
        prompt: "What’s next on the trip?",
        typing: "Passport is checking the timeline…",
        intro: "Next up in Lisbon:",
        items: [{ title: "Flight TP 1043", text: "Leaves in 3 days · gate opens 08:00." }, { title: "Online check-in", text: "Opens tomorrow at 09:00." }, { title: "Dinner at Bairro do Avillez", text: "Saturday 19:30 · table for four." }],
        widget: {
          type: "choices",
          title: "Remind the group about",
          hint: "Tap a reminder to send to the trip chat.",
          options: [
            { id: "checkin", label: "Online check-in", result: "Reminder set for tomorrow at 09:00." },
            { id: "flight", label: "Flight gate opens", result: "Reminder set for Friday at 08:00." },
            { id: "dinner", label: "Saturday dinner", result: "Reminder set for Saturday at 18:30." }
          ]
        }
      }
    ],
    quick: [
      { label: "Add my hotel", prompt: "Add the hotel: check-in Sat 15:00, check-out Mon 11:00.", typing: "Passport is adding the stay…", intro: "Added to Lisbon:", items: ["Sat 15:00 — Hotel check-in", "Mon 11:00 — Hotel check-out", "Both times now on the shared plan"] },
      { label: "Invite Maya", prompt: "Invite Maya to the Lisbon trip.", typing: "Passport is sending the invite…", intro: "Invite sent:", items: ["Maya can now open the shared plan", "Her times show in her local zone", "She can add bookings too"] },
      { label: "What’s next?", prompt: "What’s next?", typing: "Passport is checking the plan…", intro: "Next up:", items: ["Tomorrow 09:00 — Online check-in opens", "Fri 09:20 — Flight TP 1043", "Sat 19:30 — Dinner at Bairro do Avillez"] }
    ],
    panel: {
      kicker: "Passport side panel",
      title: "Lisbon trip",
      subtitle: "Bookings, times, and people in one tidy thread.",
      filters: [{ id: "all", label: "All" }, { id: "flight", label: "Flights" }, { id: "stay", label: "Stays" }, { id: "food", label: "Food" }],
      items: [
        { tag: "flight", title: "Flight TP 1043", text: "Fri 09:20 · gate opens 08:00.", meta: "TAP · Economy" },
        { tag: "stay", title: "Hotel check-in", text: "Sat 15:00 · check-out Mon 11:00.", meta: "Lisbon centre" },
        { tag: "food", title: "Dinner at Bairro do Avillez", text: "Sat 19:30 · table for four.", meta: "Confirmed" },
        { tag: "flight", title: "Online check-in", text: "Opens Thu at 09:20.", meta: "Reminder set" },
        { tag: "stay", title: "Late check-out", text: "Mon 11:00 approved.", meta: "Confirmed" }
      ],
      empty: "Nothing in this view."
    }
  },

  coinwise: {
    tabs: [
      {
        label: "This week",
        prompt: "What renews this week?",
        typing: "Coinwise is checking renewal dates…",
        intro: "Two renewals in the next seven days:",
        items: ["Thu — Design kit, €12.00", "Sat — Cloud storage, €2.99", "Monthly total so far: €64.48"],
        note: "Pick an action below. Coinwise handles the reminder.",
        widget: {
          type: "choices",
          title: "Design kit · €12.00 on Thursday",
          hint: "Tap an action for this renewal.",
          options: [
            { id: "remind", label: "Remind me the day before", result: "Reminder set for Wednesday at 10:00." },
            { id: "steps", label: "Show cancel steps", result: "Open Design kit → Settings → Plan → Cancel. Access lasts until Thursday." },
            { id: "keep", label: "Keep it", result: "Design kit stays active. No reminder for this one." }
          ]
        }
      },
      {
        label: "Monthly total",
        prompt: "Break down my monthly subscriptions.",
        typing: "Coinwise is grouping your plans…",
        intro: "By category this month:",
        items: [{ title: "Design tools", text: "€24.99 · 2 plans" }, { title: "Cloud storage", text: "€14.98 · 2 plans" }, { title: "News and reading", text: "€24.51 · 3 plans" }],
        note: "Design kit and Cloud storage make up the next two charges."
      },
      {
        label: "Cancel a plan",
        prompt: "How do I cancel Cloud storage?",
        typing: "Coinwise is finding the cancel steps…",
        intro: "Cancel steps for Cloud storage:",
        items: ["Open Settings → Plan", "Choose Cancel plan", "Keep access until Saturday"],
        note: "Tick the steps as you go. Coinwise keeps the link handy.",
        widget: {
          type: "checklist",
          title: "Cancel checklist",
          progress: "done",
          hint: "Tap a step when it is done.",
          items: [
            { id: "settings", label: "Open Settings → Plan", meta: "cloud.example.com/plan", done: false },
            { id: "cancel", label: "Choose Cancel plan", meta: "Keep access until Sat", done: false },
            { id: "confirm", label: "Check the confirmation email", meta: "Arrives in 5 minutes", done: false }
          ]
        }
      }
    ],
    quick: [
      { label: "Remind me before Thursday", prompt: "Remind me before Design kit renews.", typing: "Coinwise is setting a reminder…", intro: "Reminder set:", items: ["Wed 10:00 — “Design kit renews tomorrow for €12.00”", "No other charge this week", "Cancel steps are one tap away"] },
      { label: "Show yearly total", prompt: "What do my subscriptions cost per year?", typing: "Coinwise is adding it up…", intro: "Yearly total:", items: ["€64.48 a month", "€773.76 a year", "Unused plans would save €24.51 a month"] },
      { label: "Which plan do I use least?", prompt: "Which subscription do I use least?", typing: "Coinwise is checking usage hints…", intro: "Least used plan:", items: ["News and reading — opened 1 time in 30 days", "€24.51 a month across 3 plans", "Cancel steps are ready for each one"] }
    ],
    panel: {
      kicker: "Coinwise side panel",
      title: "Subscriptions",
      subtitle: "Every renewal in one timeline, with cancel steps ready.",
      filters: [{ id: "all", label: "All" }, { id: "week", label: "This week" }, { id: "monthly", label: "Monthly" }, { id: "unused", label: "Unused" }],
      items: [
        { tag: "week", title: "Design kit", text: "€12.00 · renews Thursday.", meta: "Reminder set" },
        { tag: "week", title: "Cloud storage", text: "€2.99 · renews Saturday.", meta: "Cancel steps open" },
        { tag: "monthly", title: "News and reading", text: "€24.51 a month across 3 plans.", meta: "Opened once in 30 days" },
        { tag: "unused", title: "Photo vault", text: "€4.99 a month · last opened 41 days ago.", meta: "Unused" },
        { tag: "unused", title: "Language club", text: "€9.99 a month · last opened 33 days ago.", meta: "Unused" }
      ],
      empty: "Nothing in this view."
    }
  },

  relay: {
    tabs: [
      {
        label: "Build failed",
        prompt: "Why did the API build fail?",
        typing: "Relay is pulling the failed log…",
        intro: "Build #4821 failed at the test step:",
        items: [{ title: "auth.spec.ts › refreshes an expired token", text: "Expected 200, received 401." }, { title: "2 of 3 jobs failed", text: "tests/auth and build/package stopped." }],
        note: "Pick a quick action below. Relay sends it to your code host.",
        widget: {
          type: "choices",
          title: "Quick actions",
          hint: "Tap an action for build #4821.",
          options: [
            { id: "retry", label: "Re-run failed jobs", result: "Re-running tests/auth and build/package. You’ll get a message when they finish." },
            { id: "log", label: "Open the full log", result: "Opening the failing test log with the token refresh lines highlighted." },
            { id: "mute", label: "Mute this service for 1 hour", result: "Muted api-service for 1 hour. Other alerts still arrive." }
          ]
        }
      },
      {
        label: "Review a PR",
        prompt: "Show PR #218.",
        typing: "Relay is loading the diff…",
        intro: "PR #218 — Add retry to token refresh:",
        items: ["2 files changed · +48 −12", "Checks: 1 failing, 2 passing", "Requested by Maya · ready for your review"],
        widget: {
          type: "choices",
          title: "Your review",
          hint: "Tap to send a review from the chat.",
          options: [
            { id: "approve", label: "Approve", result: "Pull request #218 approved. Maya can merge when checks pass." },
            { id: "changes", label: "Request changes", result: "Review saved. Relay asks you for a short note before sending." },
            { id: "comment", label: "Open the diff", result: "Opening the diff with the retry block highlighted." }
          ]
        }
      },
      {
        label: "Re-run jobs",
        prompt: "Retry the failed jobs.",
        typing: "Relay is sending the retry…",
        intro: "Re-running 2 jobs:",
        items: [{ title: "tests/auth", text: "Running · started just now." }, { title: "build/package", text: "Queued behind tests/auth." }],
        note: "You’ll get a new message when the run finishes.",
        widget: {
          type: "checklist",
          title: "Run progress",
          progress: "finished",
          hint: "Tap a job to mark it done in this demo.",
          items: [
            { id: "tests", label: "tests/auth", meta: "Running", done: false },
            { id: "build", label: "build/package", meta: "Queued", done: false }
          ]
        }
      }
    ],
    quick: [
      { label: "Approve PR #218", prompt: "Approve PR #218.", typing: "Relay is sending your approval…", intro: "Review sent:", items: ["PR #218 is approved", "Maya was notified", "Merge stays blocked until the failing check passes"] },
      { label: "Mute this service", prompt: "Mute api-service for an hour.", typing: "Relay is updating alerts…", intro: "Muted for 1 hour:", items: ["api-service will stay quiet until 11:05", "Deploy alerts for other services still arrive", "Mentions in your group still wake Relay"] },
      { label: "Show the failing test", prompt: "Show me the failing test.", typing: "Relay is finding the test…", intro: "Failing test:", items: ["auth.spec.ts › refreshes an expired token", "Expected 200, received 401", "Likely cause: the retry uses the old token"] }
    ],
    panel: {
      kicker: "Relay side panel",
      title: "Open reviews",
      subtitle: "Builds and pull requests that need you, pinned in the chat.",
      filters: [{ id: "all", label: "All" }, { id: "failing", label: "Failing" }, { id: "waiting", label: "Waiting on you" }, { id: "passing", label: "Passing" }],
      items: [
        { tag: "failing", title: "Build #4821", text: "api-service · tests/auth failed with 401.", meta: "Just now" },
        { tag: "waiting", title: "PR #218", text: "Add retry to token refresh · 1 failing check.", meta: "Maya requested your review" },
        { tag: "waiting", title: "PR #214", text: "Tidy deploy script · all checks pass.", meta: "Jon requested your review" },
        { tag: "passing", title: "Build #4819", text: "web-app deployed to production.", meta: "12 minutes ago" },
        { tag: "failing", title: "Build #4815", text: "api-service · type check failed.", meta: "Yesterday" }
      ],
      empty: "Nothing in this view."
    }
  },

  loop: {
    tabs: [
      {
        label: "New ticket",
        prompt: "Turn this into a ticket: order #5512 arrived damaged.",
        typing: "Loop is creating the ticket…",
        intro: "Ticket #208 created and assigned to you:",
        items: [{ title: "Customer", text: "Sam · order #5512 arrived damaged." }, { title: "Priority", text: "High · first reply due in 2 hours." }],
        note: "Move the ticket below. The customer sees the new status.",
        widget: {
          type: "choices",
          title: "Ticket #208 · Open",
          hint: "Tap a status to move the ticket.",
          options: [
            { id: "progress", label: "In progress", result: "Ticket moved to In progress. Sam was told the team is on it." },
            { id: "waiting", label: "Waiting on customer", result: "Ticket moved to Waiting on customer. Loop asked Sam for a photo." },
            { id: "fixed", label: "Fixed", result: "Ticket marked Fixed. Sam got the replacement details." }
          ]
        }
      },
      {
        label: "Reply to Sam",
        prompt: "Draft a reply to the customer.",
        typing: "Loop is drafting the customer reply…",
        intro: "Customer reply draft:",
        items: ["Hi Sam — sorry the order arrived damaged.", "We’re sending a replacement today.", "You’ll get tracking by 17:00."],
        note: "The draft stays in the customer tab. Internal notes stay separate."
      },
      {
        label: "Team note",
        prompt: "Add a note for the team.",
        typing: "Loop is adding the note…",
        intro: "Internal note added to #208:",
        items: ["Replacement approved by Maya", "No refund needed", "Check tracking before 17:00"],
        note: "Notes are visible to your team, never to the customer."
      }
    ],
    quick: [
      { label: "Assign to Maya", prompt: "Assign ticket #208 to Maya.", typing: "Loop is updating the owner…", intro: "Owner updated:", items: ["Ticket #208 → Maya", "Maya got a direct message with the card", "First reply is still due in 2 hours"] },
      { label: "In progress", prompt: "Mark #208 as in progress.", typing: "Loop is updating the status…", intro: "Status changed:", items: ["Open → In progress", "Sam was sent a short update", "Team notes stay in the ticket"] },
      { label: "Close the ticket", prompt: "Mark #208 as fixed.", typing: "Loop is closing the loop…", intro: "Ticket #208 is fixed:", items: ["Sam was told the replacement is on the way", "Reply time: 38 minutes", "Ticket stays searchable in the queue"] }
    ],
    panel: {
      kicker: "Loop side panel",
      title: "Support queue",
      subtitle: "Every request with an owner and a status, beside the chat.",
      filters: [{ id: "all", label: "All" }, { id: "open", label: "Open" }, { id: "progress", label: "In progress" }, { id: "fixed", label: "Fixed" }],
      items: [
        { tag: "open", title: "Ticket #208 · Sam", text: "Order #5512 arrived damaged · High priority.", meta: "Owner: you · reply due in 2h" },
        { tag: "progress", title: "Ticket #207 · Maya", text: "Change the delivery address.", meta: "Owner: Maya" },
        { tag: "fixed", title: "Ticket #206 · Jon", text: "Missing tracking link.", meta: "Fixed in 22 minutes" },
        { tag: "open", title: "Ticket #209 · Priya", text: "Invoice shows the wrong VAT number.", meta: "Owner: unassigned" },
        { tag: "progress", title: "Ticket #205 · Alex", text: "Refund for a duplicate order.", meta: "Owner: you" }
      ],
      empty: "Nothing in this view."
    }
  },

  lingo: {
    tabs: [
      {
        label: "Translate a message",
        prompt: "Translate: “Can we move the call to 4?” → Spanish",
        typing: "Lingo is translating…",
        intro: "Here you go:",
        items: ["¿Podemos mover la llamada a las 4?", "Tone — casual · names kept as written", "Tap to send, or try another language below"],
        note: "Pick another language. The translation changes in place.",
        widget: {
          type: "choices",
          title: "Try another language",
          hint: "Tap a language to translate the same message.",
          options: [
            { id: "es", label: "Spanish", result: "¿Podemos mover la llamada a las 4?" },
            { id: "fr", label: "French", result: "Est-ce qu’on peut déplacer l’appel à 16 h ?" },
            { id: "de", label: "German", result: "Können wir das Gespräch auf 16 Uhr verschieben?" }
          ]
        }
      },
      {
        label: "Whole threads",
        prompt: "Translate the last 20 messages.",
        typing: "Lingo is translating the thread…",
        intro: "Thread translated into English:",
        items: ["20 messages from 4 people", "Links and names kept as written", "Tap any message to see the original"],
        note: "Open the side panel to filter translated and original messages."
      },
      {
        label: "Match the tone",
        prompt: "Make the reply formal.",
        typing: "Lingo is changing the tone…",
        intro: "Formal version:",
        items: ["Could we move the call to 16:00?", "Polite closing added", "Names and numbers unchanged"],
        widget: {
          type: "choices",
          title: "Change the tone",
          hint: "Tap a tone to rewrite the message.",
          options: [
            { id: "casual", label: "Casual", result: "Can we push the call to 4?" },
            { id: "formal", label: "Formal", result: "Could we move the call to 16:00? Thank you." },
            { id: "short", label: "Short", result: "Call at 4 instead?", resultLabel: "Short version" }
          ]
        }
      }
    ],
    quick: [
      { label: "Translate to French", prompt: "Translate that to French.", typing: "Lingo is translating to French…", intro: "French version:", items: ["Est-ce qu’on peut déplacer l’appel à 16 h ?", "Tone — casual · names kept as written", "Tap to send it to the chat"] },
      { label: "Show the original", prompt: "Show the original message.", typing: "Lingo is switching back…", intro: "Original message:", items: ["“Can we move the call to 4?”", "Sent by Maya · 09:32", "Tap the translate button again to switch back"] },
      { label: "Keep it short", prompt: "Make it shorter.", typing: "Lingo is shortening the message…", intro: "Short version:", items: ["Call at 4 instead?", "Same meaning, fewer words", "Names and links unchanged"] }
    ],
    panel: {
      kicker: "Lingo side panel",
      title: "Conversation languages",
      subtitle: "Filter the chat to see translations or the original words.",
      filters: [{ id: "all", label: "All" }, { id: "es", label: "Spanish" }, { id: "fr", label: "French" }, { id: "original", label: "Original" }],
      items: [
        { tag: "original", title: "Maya · 09:32", text: "“Can we move the call to 4?”", meta: "Original · English" },
        { tag: "es", title: "Maya · translated", text: "“¿Podemos mover la llamada a las 4?”", meta: "Spanish · casual" },
        { tag: "fr", title: "Maya · translated", text: "“Est-ce qu’on peut déplacer l’appel à 16 h ?”", meta: "French · casual" },
        { tag: "original", title: "Jon · 09:34", text: "“Works for me. Same room as last time?”", meta: "Original · English" },
        { tag: "es", title: "Jon · translated", text: "“Por mí bien. ¿En la misma sala que la última vez?”", meta: "Spanish · casual" }
      ],
      empty: "No messages in this view."
    }
  },

  nudge: {
    tabs: [
      {
        label: "Set a reminder",
        prompt: "Remind me to send the invoice tomorrow at 9.",
        typing: "Nudge is setting the reminder…",
        intro: "Done. I’ll nudge you here:",
        items: ["Tomorrow · 09:00 — Send the invoice", "Thursday · 09:00 — Ask again if it is still open", "Reply stop to cancel this nudge"],
        note: "Pick a different time below to reschedule.",
        widget: {
          type: "choices",
          title: "Change the time",
          hint: "Tap a time to move the reminder.",
          options: [
            { id: "tomorrow", label: "Tomorrow · 09:00", result: "Reminder moved to tomorrow at 09:00." },
            { id: "afternoon", label: "Tomorrow · 14:00", result: "Reminder moved to tomorrow at 14:00." },
            { id: "thursday", label: "Thursday · 09:00", result: "Reminder moved to Thursday at 09:00." }
          ]
        }
      },
      {
        label: "Quiet hours",
        prompt: "Don’t nudge me after 19:00.",
        typing: "Nudge is saving your quiet hours…",
        intro: "Quiet hours saved:",
        items: ["Reminders arrive 08:00 – 19:00", "Anything later moves to 08:00 next day", "Urgent flags still alert you"],
        note: "Quiet hours follow your time zone, not the server’s."
      },
      {
        label: "Waiting on you",
        prompt: "Who am I still waiting to reply to?",
        typing: "Nudge is checking open replies…",
        intro: "Two replies are waiting on you:",
        items: [{ title: "Maya — pricing question", text: "Asked yesterday · oldest open reply." }, { title: "Jon — launch copy review", text: "Asked this morning · due today." }],
        widget: {
          type: "choices",
          title: "What next?",
          hint: "Tap to act on an open reply.",
          options: [
            { id: "maya", label: "Draft a reply to Maya", result: "Draft ready in your tone. Nudge marks the ask done when you send it." },
            { id: "jon", label: "Snooze Jon until 14:00", result: "Jon’s reply moved to 14:00 today. Quiet hours still apply." },
            { id: "clear", label: "Mark both as done", result: "Both replies marked done. Nothing else waits on you today." }
          ]
        }
      }
    ],
    quick: [
      { label: "Snooze to Thursday", prompt: "Snooze the invoice reminder to Thursday.", typing: "Nudge is moving the reminder…", intro: "Moved:", items: ["Thursday · 09:00 — Send the invoice", "The tomorrow reminder was removed", "Reply stop to cancel this nudge"] },
      { label: "Cancel this nudge", prompt: "Stop reminding me about the invoice.", typing: "Nudge is cancelling…", intro: "Cancelled:", items: ["No more reminders for “Send the invoice”", "You can set a new one any time", "Nothing was sent to anyone else"] },
      { label: "Remind Maya too", prompt: "Remind Maya to send the brief tomorrow at 9.", typing: "Nudge is checking the group…", intro: "Reminder set for Maya:", items: ["Maya · Tomorrow 09:00 — Send the brief", "The nudge arrives in this chat and mentions Maya", "Maya can reply done to close it"] }
    ],
    panel: {
      kicker: "Nudge side panel",
      title: "Your nudges",
      subtitle: "Every follow-up you set, with the next one first.",
      filters: [{ id: "all", label: "All" }, { id: "today", label: "Today" }, { id: "week", label: "This week" }],
      items: [
        { tag: "today", title: "Send the invoice", text: "Tomorrow at 09:00 · assigned to you.", meta: "Next nudge" },
        { tag: "today", title: "Reply to Jon", text: "Launch copy review · due today.", meta: "Waiting on you" },
        { tag: "week", title: "Ask again about the invoice", text: "Thursday at 09:00 if it is still open.", meta: "Follow-up" },
        { tag: "week", title: "Maya — Send the brief", text: "Thursday at 09:00 · in this chat.", meta: "Waiting on Maya" }
      ],
      empty: "No nudges in this view."
    }
  }
};

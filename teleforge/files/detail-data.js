/* =========================================================
   TeleForge — sample detail content for every extension
   ========================================================= */

const DETAILS = {
  polaris: {
    tagline: "Clear answers from long chats, in seconds.",
    about: "Polaris AI reads the conversation you choose and turns it into a short brief. Ask follow-up questions, pull out decisions, or draft a reply in your own tone. It works in one-to-one chats, groups, and busy channels.",
    features: [
      { title: "Thread briefs", text: "Turn hundreds of messages into five clear bullets and next steps." },
      { title: "Ask follow-ups", text: "Quiz the thread for decisions, owners, and dates without scrolling." },
      { title: "Reply drafts", text: "Get a ready-to-send answer in a tone that sounds like you." }
    ],
    steps: [
      "Add Polaris AI, then open the chat you want to summarize.",
      "Type /brief or mention Polaris and pick the messages to include.",
      "Read the summary, ask a follow-up, or copy the draft reply."
    ],
    demo: {
      ask: "Summarize this thread before my 2pm.",
      intro: "Here’s the short version:",
      lines: ["Design is approved", "Launch moves to Friday", "You own the announcement"]
    },
    worksIn: ["Chats", "Groups", "Channels"],
    permissions: [
      { label: "Read messages you select", kind: "Read", risk: "low", why: "Opens only the messages you pick when you ask for a brief or a follow-up.", data: "Text of the messages you select" },
      { label: "Send replies in the current chat", kind: "Write", risk: "low", why: "Posts the brief or a draft reply in the chat you asked from, after you tap send.", data: "Briefs and drafts you approve" }
    ],
    security: {
      limits: ["Cannot read chats you did not select", "Cannot open files, contacts, or payment details", "Cannot send a message without your tap"],
      data: "Selected messages go to Polaris Labs to build the brief. The bot keeps them only while the brief or draft is open.",
      dataRoute: "Selected text → Polaris Labs",
      retention: "Deleted when the brief closes"
    },
    developer: "Polaris Labs",
    version: "2.4.1",
    updated: "Dec 12, 2026",
    reviews: [
      { name: "Maya R.", role: "Product lead", stars: 5, text: "It runs my whole week. I open a busy group, type /brief, and know exactly what I need to do." },
      { name: "Daniel K.", role: "Founder", stars: 5, text: "The reply drafts sound like me, not a robot. I use it every morning." }
    ]
  },

  dayline: {
    tagline: "Meetings and reminders that plan themselves.",
    about: "Dayline turns a quick message into a booked meeting, a shared agenda, and a reminder that arrives on time. Everyone in the chat can see the plan, so nobody has to chase updates.",
    features: [
      { title: "Find a time", text: "Offer slots that work for everyone and book the one the group picks." },
      { title: "Shared agendas", text: "Keep talking points and notes attached to the meeting in one card." },
      { title: "Smart reminders", text: "Send a nudge before the meeting and a recap when it ends." }
    ],
    steps: [
      "Add Dayline and invite it to your team chat.",
      "Type /meet followed by a topic and a few time options.",
      "Pick a slot. Dayline sends invites, reminders, and a notes card."
    ],
    demo: {
      ask: "Find 30 minutes for the launch review.",
      intro: "Three slots work for everyone:",
      lines: ["Tue 10:00 – 10:30", "Wed 14:00 – 14:30", "Thu 09:30 – 10:00"]
    },
    worksIn: ["Chats", "Groups"],
    permissions: [
      { label: "Read the messages you send to Dayline", kind: "Read", risk: "low", why: "Reads the request you send to the bot, such as /meet and its time options.", data: "Commands and messages sent to Dayline" },
      { label: "Send reminders in this chat", kind: "Write", risk: "low", why: "Posts invites, agenda cards, and reminders in the chat where you added it.", data: "Meeting details you provide" }
    ],
    security: {
      limits: ["Cannot read other messages in the group", "Cannot see your personal calendar unless you share it", "Cannot message people outside this chat"],
      data: "Requests and meeting details stay in the chat and with Dayline Studio to send reminders. The bot removes them when the meeting ends.",
      dataRoute: "Chat commands → Dayline Studio",
      retention: "Until the meeting ends"
    },
    developer: "Dayline Studio",
    version: "1.9.0",
    updated: "Dec 9, 2026",
    reviews: [
      { name: "Priya S.", role: "Operations manager", stars: 5, text: "Scheduling used to take ten messages. Now it takes one." },
      { name: "Tom W.", role: "Team lead", stars: 5, text: "The agenda cards keep our weekly review on track." }
    ]
  },

  folio: {
    tagline: "Split bills and settle up without the awkward math.",
    about: "Folio keeps shared costs tidy. Snap a receipt, choose who was there, and Folio works out who owes what. It tracks balances over time and sends polite reminders when something is still open.",
    features: [
      { title: "Receipt split", text: "Snap a bill and assign items to the people who shared them." },
      { title: "Shared balances", text: "See running totals for trips, dinners, and house costs." },
      { title: "Gentle reminders", text: "Nudge people who still owe without writing the message yourself." }
    ],
    steps: [
      "Add Folio to the chat where you share costs.",
      "Send a photo of the receipt or type /split and the total.",
      "Pick who shared it. Folio posts the amounts and tracks who has paid."
    ],
    demo: {
      ask: "Split this €84 dinner between the four of us.",
      intro: "Here’s who owes what:",
      lines: ["You — €21.00", "Maya — €21.00 (paid)", "Jon — €21.00", "Sam — €21.00"]
    },
    worksIn: ["Chats", "Groups"],
    permissions: [
      { label: "Read receipts and amounts you send", kind: "Read", risk: "low", why: "Reads the receipt photo or total you send to split a cost.", data: "Receipt photos and amounts" },
      { label: "Send payment reminders in this chat", kind: "Write", risk: "low", why: "Posts splits and polite reminders in the group where you added Folio.", data: "Names, amounts, and paid status" }
    ],
    security: {
      limits: ["Cannot move money or take payments", "Cannot read chats where it was not added", "Cannot see your bank or card details"],
      data: "Receipts and amounts stay in the chat and with Folio to track balances. Photos are removed after the split is saved.",
      dataRoute: "Receipts and amounts → Folio",
      retention: "Photo removed after the split; balances stay while open"
    },
    developer: "Folio Finance",
    version: "3.1.2",
    updated: "Dec 5, 2026",
    reviews: [
      { name: "Lucas M.", role: "Freelance designer", stars: 5, text: "Trips with friends are finally drama-free. Folio remembers who paid for what." },
      { name: "Aisha B.", role: "Accountant", stars: 4, text: "The reminders are polite enough that nobody gets annoyed." }
    ]
  },

  lumen: {
    tagline: "On-brand visuals, made inside the conversation.",
    about: "Lumen helps teams make images without leaving Telegram. Describe the asset you need, pick a style from your brand kit, and get edits or new sizes in seconds. It is made for quick mockups, social posts, and campaign variants.",
    features: [
      { title: "Brand styles", text: "Save colors, fonts, and logo placement once, then reuse them in every image." },
      { title: "Smart resizing", text: "Turn one post into crops for stories, feeds, and banners." },
      { title: "Quick edits", text: "Ask for a new background, headline, or color and get a revised version." }
    ],
    steps: [
      "Add Lumen and open the chat or group where you plan to work.",
      "Describe the image you need, or upload a file to edit.",
      "Pick a result, ask for a change, or export it in the size you want."
    ],
    demo: {
      ask: "Make a launch post in our brand colors.",
      intro: "Here are two options:",
      lines: ["Option A — bold headline on sky blue", "Option B — product photo with a soft gradient", "Both are sized for 1080 × 1080"]
    },
    worksIn: ["Chats", "Groups", "Channels"],
    permissions: [
      { label: "Read prompts and files you share with Lumen", kind: "Read", risk: "low", why: "Reads only the prompt, image, or file you attach to a request.", data: "Prompts and files you attach" },
      { label: "Send images to the current chat", kind: "Write", risk: "low", why: "Posts the image or mockup back to the chat where you asked.", data: "Images Lumen creates" }
    ],
    security: {
      limits: ["Cannot browse your device files", "Cannot read earlier chats", "Cannot post to other chats"],
      data: "Prompts and files are sent to Lumen to create the image. Attachments are removed after the image is delivered.",
      dataRoute: "Prompt and attachments → Lumen",
      retention: "Attachments removed after delivery"
    },
    developer: "Lumen Creative",
    version: "2.0.3",
    updated: "Dec 11, 2026",
    reviews: [
      { name: "Hannah L.", role: "Brand manager", stars: 5, text: "Our social posts look consistent now, and I make them in two minutes." },
      { name: "Marco V.", role: "Product designer", stars: 4, text: "Great for fast mockups. I would like more font choices." }
    ]
  },

  tally: {
    tagline: "Polls, sign-ups, and forms that people finish.",
    about: "Tally turns a simple question into a clean poll, sign-up sheet, or short form. Results update in one card, so the group always sees the latest answers without hunting through replies.",
    features: [
      { title: "One-tap polls", text: "Ask a question and let people vote from a tidy list of buttons." },
      { title: "Sign-up sheets", text: "Share slots for a potluck, rota, or volunteer shift." },
      { title: "Live results", text: "Watch answers arrive in one card, then export the list." }
    ],
    steps: [
      "Add Tally to the group where you need answers.",
      "Type /poll, /signup, or /form and list your options.",
      "Share the card. Tally updates it as people respond."
    ],
    demo: {
      ask: "/signup Saturday picnic — salad, drinks, dessert, plates",
      intro: "Sign-up sheet ready. Tap to claim a slot:",
      lines: ["Salad — Maya", "Drinks — open", "Dessert — open", "Plates — open"]
    },
    worksIn: ["Groups", "Channels"],
    permissions: [
      { label: "Read commands you send to Tally", kind: "Read", risk: "low", why: "Reads the poll or form command you send and the votes people cast.", data: "Poll questions, options, and votes" },
      { label: "Edit its own cards in this chat", kind: "Write", risk: "low", why: "Updates the poll card it posted so results stay current.", data: "Poll cards Tally created" }
    ],
    security: {
      limits: ["Cannot edit messages from other people", "Cannot read chats where it was not added", "Cannot collect emails or payments"],
      data: "Poll questions and votes stay in the chat and with Tally to show results. Results are removed when the poll closes.",
      dataRoute: "Poll commands and votes → Tally",
      retention: "Until the poll closes"
    },
    developer: "Tally Tools",
    version: "1.6.4",
    updated: "Dec 3, 2026",
    reviews: [
      { name: "Omar H.", role: "Community organiser", stars: 5, text: "Our weekend football list fills up in minutes now." },
      { name: "Grace T.", role: "Teacher", stars: 4, text: "Simple and clean. The live results card saves a lot of scrolling." }
    ]
  },

  echo: {
    tagline: "Let the group pick the soundtrack.",
    about: "Echo brings music sharing into the chat. Drop in a clip or a track link, add it to a shared queue, and let everyone vote. The next track plays automatically so the vibe never stops.",
    features: [
      { title: "Shared queue", text: "Collect tracks from everyone and keep the running order in one place." },
      { title: "Group voting", text: "Upvote tracks to move them up, or skip a dud together." },
      { title: "Clip finder", text: "Describe a song or paste a lyric to find the right track." }
    ],
    steps: [
      "Add Echo to your group or channel.",
      "Share a track link or type /queue followed by a song name.",
      "Vote on the list. Echo plays the next pick when the room is ready."
    ],
    demo: {
      ask: "Add this one to the party queue. Any good follow-ups?",
      intro: "Added to the queue at #3. Two tracks fit the same mood:",
      lines: ["1. Midnight City — M83", "2. Instant Crush — Daft Punk", "3. Your pick — up next"]
    },
    worksIn: ["Chats", "Groups", "Channels"],
    permissions: [
      { label: "Read links and commands you send", kind: "Read", risk: "low", why: "Reads the track links and queue commands you send to the bot.", data: "Links and queue commands" },
      { label: "Send track cards in this chat", kind: "Write", risk: "low", why: "Posts playable cards and the group queue to the chat.", data: "Track titles, artwork, and queue order" }
    ],
    security: {
      limits: ["Cannot access your music library or device files", "Cannot read chats where it was not added", "Cannot post outside the group"],
      data: "Links and queue commands go to Echo to build the playlist. The bot keeps the queue only while the session is open.",
      dataRoute: "Links and commands → Echo",
      retention: "Queue removed when the session ends"
    },
    developer: "Echo Audio",
    version: "1.8.2",
    updated: "Dec 1, 2026",
    reviews: [
      { name: "Zoe P.", role: "Barista", stars: 5, text: "Our Friday playlist is now a group sport. Everyone loves the voting." },
      { name: "Ben C.", role: "Student", stars: 4, text: "Finding songs from a half-remembered lyric is scarily good." }
    ]
  },

  passport: {
    tagline: "One tidy thread for every trip.",
    about: "Passport gathers bookings, plans, and people in one place. Forward a confirmation and it pulls out the dates, adds a countdown, and keeps your travel crew on the same page.",
    features: [
      { title: "Booking inbox", text: "Forward flights, hotels, and tickets and get a clean timeline." },
      { title: "Shared plan", text: "Give everyone the same itinerary with times in their local zone." },
      { title: "Live countdown", text: "See the next departure, check-in, or dinner in the chat." }
    ],
    steps: [
      "Add Passport and create a trip with /trip and a name.",
      "Forward booking emails or message a plan to the trip thread.",
      "Invite your crew and check the timeline whenever plans change."
    ],
    demo: {
      ask: "Add my flight to the Lisbon trip: TP 1043, Fri 09:20.",
      intro: "Added to Lisbon · 12–16 March:",
      lines: ["Fri 09:20 — Flight TP 1043, gate opens 08:00", "Sat 19:30 — Dinner at Bairro do Avillez", "Mon 11:00 — Hotel check-out"]
    },
    worksIn: ["Chats", "Groups"],
    permissions: [
      { label: "Read messages and bookings you forward", kind: "Read", risk: "low", why: "Reads only the bookings and trip messages you forward or send to Passport.", data: "Forwarded bookings and trip messages" },
      { label: "Send trip reminders in this chat", kind: "Write", risk: "low", why: "Posts trip plans and time-based reminders in your travel chat.", data: "Trip dates and plan details" }
    ],
    security: {
      limits: ["Cannot access your passport, ID, or payment cards", "Cannot read your private chats", "Cannot book or pay for travel"],
      data: "Forwarded bookings and trip details stay with Passport to build the plan. The bot deletes them when the trip ends.",
      dataRoute: "Forwarded bookings → Passport",
      retention: "Until the trip ends"
    },
    developer: "Passport Travel",
    version: "2.2.0",
    updated: "Dec 8, 2026",
    reviews: [
      { name: "Sofia G.", role: "Marketing lead", stars: 5, text: "I stopped screenshotting confirmations. Everything for our trip is in one card." },
      { name: "Ethan R.", role: "Photographer", stars: 5, text: "The shared countdown is a small thing that makes me smile." }
    ]
  },

  coinwise: {
    tagline: "Know where every subscription goes.",
    about: "Coinwise lists the subscriptions that quietly charge your account each month. Add a card or forward a receipt to see totals by service, get a warning before a renewal, and find plans you forgot about.",
    features: [
      { title: "Renewal calendar", text: "See every upcoming charge on one simple timeline." },
      { title: "Spend by service", text: "Group subscriptions by category and spot the ones you rarely use." },
      { title: "Cancel checklist", text: "Get the exact steps and link to cancel a plan before it renews." }
    ],
    steps: [
      "Add Coinwise and choose the alerts you want.",
      "Forward a receipt or add a subscription with its price and renewal date.",
      "Check the monthly total and act on any renewal alerts."
    ],
    demo: {
      ask: "What renews this week?",
      intro: "Two renewals in the next seven days:",
      lines: ["Thu — Design kit, €12.00", "Sat — Cloud storage, €2.99", "Monthly total so far: €64.48"]
    },
    worksIn: ["Chats"],
    permissions: [
      { label: "Read receipts and amounts you send", kind: "Read", risk: "low", why: "Reads only the receipts, alerts, or totals you send to track subscriptions.", data: "Receipts, amounts, and renewal dates" },
      { label: "Send renewal alerts to this chat", kind: "Write", risk: "low", why: "Posts alerts before a subscription renews and when you ask for a summary.", data: "Subscription names, amounts, and dates" }
    ],
    security: {
      limits: ["Cannot connect to your bank or card", "Cannot cancel subscriptions or move money", "Cannot read chats you did not send to it"],
      data: "Receipts and renewal details go to Coinwise to track subscriptions. The bot keeps them until you delete the subscription.",
      dataRoute: "Receipts and amounts → Coinwise",
      retention: "Until you delete the subscription"
    },
    developer: "Coinwise Labs",
    version: "1.4.5",
    updated: "Dec 6, 2026",
    reviews: [
      { name: "Nina K.", role: "Project manager", stars: 5, text: "It found three subscriptions I had completely forgotten about." },
      { name: "Samuel O.", role: "Engineer", stars: 4, text: "Clear overview and no fuss. I check it once a week." }
    ]
  },

  relay: {
    tagline: "Ship fixes from your phone.",
    about: "Relay brings deploy alerts and code review into Telegram. See a failed build, open the pull request, and approve or comment without opening a laptop. When something breaks, the alert arrives with the logs you need.",
    features: [
      { title: "Deploy alerts", text: "Get a clear message when a build fails, with the log lines that matter." },
      { title: "Review requests", text: "Open a diff, leave a comment, or approve a pull request." },
      { title: "Quick actions", text: "Re-run a job, mute a noisy service, or assign an issue from the card." }
    ],
    steps: [
      "Add Relay and connect your code host from its setup card.",
      "Choose the repositories and events you want to follow.",
      "Act on alerts and review requests directly from the chat."
    ],
    demo: {
      ask: "Why did the API build fail?",
      intro: "Build #4821 failed at the test step:",
      lines: ["auth.spec.ts › refreshes an expired token", "Expected 200, received 401", "Reply retry to re-run failed jobs"]
    },
    worksIn: ["Chats", "Groups"],
    permissions: [
      { label: "Receive alerts for repositories you connect", kind: "Read", risk: "medium", why: "Reads build, deploy, and pull-request events from the code host you link.", data: "Build status, logs, and pull-request details" },
      { label: "Send commands to your code host", kind: "External", risk: "medium", why: "Sends the action you tap, such as re-run or approve, back to your code host.", data: "Actions you approve, sent to your code host" }
    ],
    security: {
      limits: ["Cannot push code or merge without your tap", "Cannot read repositories you did not connect", "Cannot access private chats"],
      data: "Repository events are sent from your code host to Relay. Relay stores no code; it keeps only the link you approved.",
      dataRoute: "Your code host ↔ Relay",
      retention: "Events removed after 30 days"
    },
    developer: "Relay Systems",
    version: "3.0.0",
    updated: "Dec 10, 2026",
    reviews: [
      { name: "Ravi N.", role: "Staff engineer", stars: 5, text: "I approved two hotfixes from a train last week. That never happens." },
      { name: "Elena D.", role: "CTO", stars: 5, text: "Alerts are short and useful, not another wall of noise." }
    ]
  },

  loop: {
    tagline: "Support messages become tracked tickets.",
    about: "Loop watches the support inbox you connect and turns each request into a ticket with an owner and a status. Reply to the customer from the card, add notes for the team, and close the loop when the fix ships.",
    features: [
      { title: "Inbox to ticket", text: "Turn any message into a ticket with one tap or a simple rule." },
      { title: "Team notes", text: "Keep internal notes and customer replies together, clearly apart." },
      { title: "Status updates", text: "Let customers know when their issue is open, in progress, or fixed." }
    ],
    steps: [
      "Add Loop and connect your support inbox.",
      "Choose which messages should become tickets automatically.",
      "Assign, reply, and update status from the ticket card."
    ],
    demo: {
      ask: "Turn this into a ticket: order #5512 arrived damaged.",
      intro: "Ticket #208 created and assigned to you:",
      lines: ["Customer — order #5512 arrived damaged", "Priority — High", "Status — Open · first reply due in 2h"]
    },
    worksIn: ["Groups", "Channels"],
    permissions: [
      { label: "Read connected support inbox messages", kind: "Read", risk: "medium", why: "Reads customer messages in the support inbox you connect to Loop.", data: "Customer names, messages, and ticket history" },
      { label: "Send replies to customers and updates to your team", kind: "Write", risk: "medium", why: "Sends the replies and status updates you approve to customers and your team.", data: "Replies, internal notes, and status changes" }
    ],
    security: {
      limits: ["Cannot send a customer reply without your tap", "Cannot read chats outside the support inbox", "Cannot issue refunds or move money"],
      data: "Inbox messages and replies pass through Loop to build tickets. Tickets stay until you close or delete them.",
      dataRoute: "Support inbox ↔ Loop",
      retention: "Until you delete the ticket"
    },
    developer: "Loop Works",
    version: "1.7.1",
    updated: "Dec 12, 2026",
    reviews: [
      { name: "Kim J.", role: "Operations lead", stars: 5, text: "Our small team finally has a support queue we actually check." },
      { name: "Alex F.", role: "Developer", stars: 4, text: "The reply and note tabs keep customer messages from getting mixed up." }
    ]
  },

  lingo: {
    tagline: "Every message, in your language.",
    about: "Lingo translates individual messages or whole conversations in more than 40 languages. It keeps names, links, and formatting intact, and it can match the tone of the chat so replies sound natural.",
    features: [
      { title: "Inline translation", text: "Translate any message by tapping the Lingo button next to it." },
      { title: "Whole threads", text: "Catch up on a busy multilingual group without copying text elsewhere." },
      { title: "Tone match", text: "Choose casual, polite, or formal language for outgoing replies." }
    ],
    steps: [
      "Add Lingo to any chat or group.",
      "Tap the translate button on a message or type /tr before your text.",
      "Pick the target language and send the result."
    ],
    demo: {
      ask: "Translate: “Can we move the call to 4?” → Spanish",
      intro: "Here you go:",
      lines: ["¿Podemos mover la llamada a las 4?", "Tone — casual · Names kept as written", "Tap to send or ask for another language"]
    },
    worksIn: ["Chats", "Groups", "Channels"],
    permissions: [
      { label: "Read the messages you choose to translate", kind: "Read", risk: "low", why: "Reads only the messages you pick or forward to translate.", data: "Selected message text" },
      { label: "Send translations to the current chat", kind: "Write", risk: "low", why: "Posts the translation to the chat where you asked for it.", data: "Translated text" }
    ],
    security: {
      limits: ["Cannot read messages you did not choose", "Cannot read chats where it was not added", "Cannot store voice messages or files"],
      data: "Selected text goes to Lingo to translate and is removed after the translation is shown.",
      dataRoute: "Selected text → Lingo",
      retention: "Removed after the translation"
    },
    developer: "Lingo Labs",
    version: "2.8.0",
    updated: "Dec 12, 2026",
    reviews: [
      { name: "Camila S.", role: "Account manager", stars: 5, text: "I work with clients in six countries and Lingo handles every message." },
      { name: "Jonas B.", role: "Researcher", stars: 5, text: "Thread translation is quick and keeps links working." }
    ]
  },

  nudge: {
    tagline: "Follow-ups that stay friendly.",
    about: "Nudge keeps track of the small promises that slip. Flag a message, pick a time, and Nudge reminds the right person with a polite note. It also reminds you when you are the one who owes a reply.",
    features: [
      { title: "Remind anyone", text: "Flag a message and ask Nudge to bring it back at the right time." },
      { title: "Quiet hours", text: "Choose when reminders can arrive so nobody gets pinged at midnight." },
      { title: "Reply tracker", text: "See which requests are still waiting on you." }
    ],
    steps: [
      "Add Nudge and set your quiet hours once.",
      "Reply /nudge to a message and choose when it should return.",
      "Nudge sends a friendly prompt and marks the ask done when someone replies."
    ],
    demo: {
      ask: "Remind me to send the invoice tomorrow at 9.",
      intro: "Done. I’ll nudge you here:",
      lines: ["Tomorrow · 09:00 — Send invoice", "Thursday · 09:00 — Ask again if it is still open", "Reply stop to cancel this nudge"]
    },
    worksIn: ["Chats", "Groups"],
    permissions: [
      { label: "Read messages you flag or ask to track", kind: "Read", risk: "low", why: "Reads only the message you flag or the reminder text you send to Nudge.", data: "Flagged messages and reminder text" },
      { label: "Send reminders in this chat", kind: "Write", risk: "low", why: "Posts reminders and follow-up nudges in the chat where you set them.", data: "Reminder text, times, and owner names" }
    ],
    security: {
      limits: ["Cannot read unflagged chats", "Cannot message people outside the chat", "Cannot see your personal calendar"],
      data: "Reminder text and times stay with Nudge to send the nudge. They are deleted after the nudge is sent or cancelled.",
      dataRoute: "Reminders → Nudge",
      retention: "Deleted after send or cancel"
    },
    developer: "Nudge Co.",
    version: "1.5.0",
    updated: "Dec 7, 2026",
    reviews: [
      { name: "Leah M.", role: "Sales lead", stars: 5, text: "It is the polite colleague who remembers every tiny follow-up for me." },
      { name: "Arjun P.", role: "Product manager", stars: 4, text: "Quiet hours make it easy to live with." }
    ]
  }
};

/* =========================================================
   TeleForge — versioned release notes for built-in listings
   Latest entry in each list matches version and updated date
   in detail-data.js.
   ========================================================= */

const CHANGELOGS = {
  polaris: [
    {
      version: "2.4.1",
      date: "2026-12-12",
      title: "Steadier briefs on long threads",
      changes: [
        { type: "fix", text: "Threads over 500 messages no longer cut off the last decisions and owners." },
        { type: "improve", text: "Each brief now lists owners next to their action items." },
        { type: "fix", text: "Replying to a single message with /brief now uses only that message." },
        { type: "web", text: "Fixed the summary card that ran past the right edge in Telegram Web K after the side menu moved." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Brief cards, Copy, and Ask a follow-up fit the chat column at 360 px and wider." },
        { client: "Telegram Web K", status: "fixed", text: "Summary card width now adapts to the narrower chat column after the sidebar layout change." }
      ]
    },
    {
      version: "2.4.0",
      date: "2026-11-24",
      title: "Follow-up questions in the same card",
      changes: [
        { type: "new", text: "Ask up to five follow-up questions about a brief without sending a new command." },
        { type: "new", text: "Copy draft puts the reply on your clipboard in one tap." },
        { type: "fix", text: "Long group names no longer break the header on small screens." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Follow-up buttons sit below the brief and remain visible when the composer grows." },
        { client: "Telegram Web K", status: "works", text: "Copy draft works in the web app and in the desktop client." }
      ]
    },
    {
      version: "2.3.2",
      date: "2026-11-02",
      title: "Quieter in busy groups",
      changes: [
        { type: "fix", text: "Two mentions in the same second no longer produce two replies." },
        { type: "improve", text: "Briefs skip forwarded ads and giveaway posts." },
        { type: "security", text: "A short note now reminds you which messages are sent to the Polaris service when you pick them." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "The selected-messages counter no longer overlaps the Send button." }
      ]
    },
    {
      version: "2.2.0",
      date: "2026-10-15",
      title: "Reply drafts in your tone",
      changes: [
        { type: "new", text: "Draft a reply from any brief and edit it before you send." },
        { type: "improve", text: "Drafts keep names, dates, and numbers from the thread." },
        { type: "fix", text: "Markdown headings now render as bold text instead of raw symbols." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Draft cards scroll with the chat and keep the Send button in reach." },
        { client: "Telegram Web K", status: "fixed", text: "Fixed raw markdown symbols that showed in draft replies in older Web K builds." }
      ]
    },
    {
      version: "2.1.0",
      date: "2026-09-28",
      title: "Thread briefs arrive",
      changes: [
        { type: "new", text: "Turn selected messages into a short brief with decisions and next steps." },
        { type: "new", text: "Adds a /brief command for fast use in groups." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  dayline: [
    {
      version: "1.9.0",
      date: "2026-12-09",
      title: "Meeting cards that follow the chat",
      changes: [
        { type: "new", text: "Each meeting now gets one card with the time, agenda, and notes in the same place." },
        { type: "improve", text: "Time options show in each guest’s own time zone." },
        { type: "fix", text: "Fixed a wrong date for guests who joined from a different time zone." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Meeting cards and slot buttons fit the chat column after the composer height change." },
        { client: "Telegram Web K", status: "fixed", text: "The date picker no longer opens behind the chat header in Web K." }
      ]
    },
    {
      version: "1.8.2",
      date: "2026-11-18",
      title: "Reminders around clock changes",
      changes: [
        { type: "fix", text: "Reminders no longer fire twice when the clocks change for daylight saving time." },
        { type: "fix", text: "A reminder moved to a new time replaces the old one." },
        { type: "web", text: "Fixed close buttons that sat off screen in Telegram Web K on narrow windows." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Slot buttons wrap two per row instead of running under the chat list." }
      ]
    },
    {
      version: "1.8.0",
      date: "2026-10-30",
      title: "Shared agendas",
      changes: [
        { type: "new", text: "Keep talking points and notes on the meeting card for everyone in the chat." },
        { type: "improve", text: "A new 24-hour time setting for teams that do not use AM and PM." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Agenda notes open in a card that stays inside the chat column." },
        { client: "Telegram Web K", status: "works", text: "Long agenda items wrap without a horizontal scrollbar." }
      ]
    },
    {
      version: "1.7.1",
      date: "2026-10-08",
      title: "Faster /meet setup",
      changes: [
        { type: "fix", text: "Sending /meet with no time options now offers the next three work days instead of failing." },
        { type: "fix", text: "Fixed a double invite when the same guest tapped a slot twice." },
        { type: "web", text: "The invite link now opens in Telegram Web A after the new tab prompt change." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Invite links open correctly when Telegram Web asks before switching tabs." }
      ]
    }
  ],

  folio: [
    {
      version: "3.1.2",
      date: "2026-12-05",
      title: "Receipts at any angle",
      changes: [
        { type: "fix", text: "Receipt photos taken at an angle now read totals and item lines correctly." },
        { type: "fix", text: "Euro amounts round to the cent instead of showing long decimals." },
        { type: "improve", text: "A split now shows who has paid at a glance." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Receipt upload and the split card fit the chat column at 360 px." },
        { client: "Telegram Web K", status: "fixed", text: "The photo picker no longer closes before the image finishes uploading." }
      ]
    },
    {
      version: "3.1.0",
      date: "2026-11-14",
      title: "Partial payments and settle-up",
      changes: [
        { type: "new", text: "Record a partial payment when someone pays back in more than one go." },
        { type: "new", text: "Settle up closes a shared balance and posts a short summary." },
        { type: "fix", text: "Fixed totals when a receipt line is assigned to nobody." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Settle-up buttons stay inside the card on narrow web windows." },
        { client: "Telegram Web K", status: "works", text: "Tested with the compact chat layout." }
      ]
    },
    {
      version: "3.0.2",
      date: "2026-10-26",
      title: "No more double shares",
      changes: [
        { type: "fix", text: "Forwarding a split card to another chat no longer adds people twice." },
        { type: "fix", text: "Fixed reminder wording for amounts under one euro." },
        { type: "web", text: "Fixed the note field hidden by the on-screen keyboard in Telegram Web A on tablets." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "The note field scrolls into view above the keyboard on tablets." }
      ]
    },
    {
      version: "3.0.0",
      date: "2026-10-02",
      title: "Balances over time",
      changes: [
        { type: "new", text: "Shared balances now keep a running history for trips, dinners, and house costs." },
        { type: "improve", text: "Reminders are shorter and say how long a balance has been open." },
        { type: "security", text: "Receipt photos are deleted after the split is saved. Only names, amounts, and paid status stay." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Balance history opens in a card without leaving the chat." },
        { client: "Telegram Web K", status: "works", text: "Reminder buttons show in one row on desktop widths." }
      ]
    }
  ],

  lumen: [
    {
      version: "2.0.3",
      date: "2026-12-11",
      title: "Faster image cards in Web K",
      changes: [
        { type: "fix", text: "The progress bar no longer sticks at 90% on files over 10 MB." },
        { type: "improve", text: "Exports use smaller files with the same visible quality." },
        { type: "web", text: "Fixed the caption bar that covered the download button in Telegram Web K." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Preview cards fit a 320 px chat column after the composer resize." },
        { client: "Telegram Web K", status: "fixed", text: "Download and Copy buttons no longer sit under the caption bar." }
      ]
    },
    {
      version: "2.0.0",
      date: "2026-11-21",
      title: "Mockup templates and logo variants",
      changes: [
        { type: "new", text: "Pick from 12 mockup templates for phones, laptops, and cards." },
        { type: "new", text: "Make light and dark logo variants from one prompt." },
        { type: "improve", text: "2x exports finish about twice as fast on large images." },
        { type: "fix", text: "Fixed prompts that include a file name with spaces." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Template picker opens as a grid that fits the chat column." },
        { client: "Telegram Web K", status: "works", text: "Logo variant buttons stay in one row on desktop widths." }
      ]
    },
    {
      version: "1.9.1",
      date: "2026-11-01",
      title: "Transparent PNG fixes",
      changes: [
        { type: "fix", text: "Transparent PNG files no longer show a black background." },
        { type: "fix", text: "Fixed upside-down images from some phone cameras." },
        { type: "web", text: "Saving an image with the right-click menu in Telegram Web A now keeps the full size." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Right-click save keeps the full image size after the browser menu change." }
      ]
    },
    {
      version: "1.8.0",
      date: "2026-10-09",
      title: "Brand colors per chat",
      changes: [
        { type: "new", text: "Save brand colors and fonts for each chat so every image matches." },
        { type: "improve", text: "Image prompts now keep words that are inside quotes." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Saved colors open in a compact row under the prompt box." },
        { client: "Telegram Web K", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  tally: [
    {
      version: "1.6.4",
      date: "2026-12-03",
      title: "Poll edits that hold",
      changes: [
        { type: "fix", text: "Closing a poll early now shows the final vote counts to everyone." },
        { type: "fix", text: "Fixed a lost vote when two people voted at the same moment." },
        { type: "improve", text: "Results now show the share of votes as a short bar." },
        { type: "web", text: "Fixed poll result bars that ran past the card in Telegram Web A after the composer grew." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Result bars stay inside the card after the taller composer change." },
        { client: "Telegram Web K", status: "fixed", text: "The “Anonymous” label is no longer cut off on narrow screens." }
      ]
    },
    {
      version: "1.6.0",
      date: "2026-11-12",
      title: "Forms with required fields",
      changes: [
        { type: "new", text: "Mark fields as required and block empty replies until they are filled." },
        { type: "new", text: "Add a short help line under any question." },
        { type: "improve", text: "Vote results sort from most to fewest votes." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Form fields keep focus after the chat scrolls on a phone browser." },
        { client: "Telegram Web K", status: "works", text: "Required field marks show in dark and light themes." }
      ]
    },
    {
      version: "1.5.2",
      date: "2026-10-22",
      title: "One tap, one vote",
      changes: [
        { type: "fix", text: "A quick double tap no longer counts as two votes." },
        { type: "fix", text: "Fixed answer buttons that jumped when the poll was edited." },
        { type: "web", text: "Fixed answer buttons that stacked one per row in Telegram Web K on narrow windows." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Two answer buttons now share one row when space allows." }
      ]
    },
    {
      version: "1.5.0",
      date: "2026-10-01",
      title: "Quick sign-up lists",
      changes: [
        { type: "new", text: "Run a sign-up list with limited places and a waiting list." },
        { type: "new", text: "Export votes and sign-ups as a CSV file." },
        { type: "security", text: "Only chat members can vote or sign up when the host turns on the chat check." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Waiting-list notices show under the poll card." },
        { client: "Telegram Web K", status: "works", text: "CSV export works in the web app and the desktop client." }
      ]
    }
  ],

  echo: [
    {
      version: "1.8.2",
      date: "2026-12-01",
      title: "Queue stays in sync",
      changes: [
        { type: "fix", text: "The queue no longer skips a track when two people add one at the same time." },
        { type: "fix", text: "A removed track stays removed after the chat reconnects." },
        { type: "improve", text: "Queue position now shows next to each track." },
        { type: "web", text: "Fixed the audio player losing its controls after a chat switch in Telegram Web A." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Player controls stay attached to the card when you switch chats." },
        { client: "Telegram Web K", status: "fixed", text: "The Add to queue button is no longer cut off at the card edge." }
      ]
    },
    {
      version: "1.8.0",
      date: "2026-11-09",
      title: "Group queue votes",
      changes: [
        { type: "new", text: "Let the group vote on which track plays next when the queue has more than one pick." },
        { type: "new", text: "Use /skip when more than half of the listeners agree to move on." },
        { type: "improve", text: "Playlist import now takes up to 50 links at once." },
        { type: "fix", text: "Fixed playlist order for links with different address formats." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Queue vote buttons fit the chat column after the composer height change." },
        { client: "Telegram Web K", status: "works", text: "Track titles with long artist names wrap to a second line." }
      ]
    },
    {
      version: "1.7.1",
      date: "2026-10-19",
      title: "Right clip from shared links",
      changes: [
        { type: "fix", text: "Links with a ?si= tracking tag now play the right clip." },
        { type: "fix", text: "Added tracks no longer show twice after a page reload." },
        { type: "web", text: "Fixed the link preview that covered the play button in Telegram Web A." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "The play button stays visible when a link preview loads above the card." }
      ]
    },
    {
      version: "1.7.0",
      date: "2026-09-30",
      title: "Shared playlists",
      changes: [
        { type: "new", text: "Save one playlist per chat and play it in the same order for everyone." },
        { type: "new", text: "Add a track from any message that contains a link." },
        { type: "improve", text: "Clip titles now drop extra tracking text and show the real title." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Saved playlists open in a card inside the chat." },
        { client: "Telegram Web K", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  passport: [
    {
      version: "2.2.0",
      date: "2026-12-08",
      title: "Trip plans beside the chat",
      changes: [
        { type: "new", text: "A trip plan card now holds dates, flights, stays, and the crew list in one place." },
        { type: "fix", text: "Forwarded booking emails with US dates now read as month, day, year." },
        { type: "improve", text: "Flight numbers are found in more booking formats." },
        { type: "web", text: "Fixed date badges that moved outside the card in Telegram Web K after the sidebar update." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "The trip plan card and its buttons fit the chat column at 360 px." },
        { client: "Telegram Web K", status: "fixed", text: "Date badges stay inside the card next to the narrower chat column." }
      ]
    },
    {
      version: "2.1.3",
      date: "2026-11-17",
      title: "Time zones on the go",
      changes: [
        { type: "fix", text: "Reminder times now stay correct when a trip crosses time zones." },
        { type: "fix", text: "Fixed a missing check-in button for trips with no flight number." },
        { type: "web", text: "Long hotel names now wrap in Telegram Web K instead of running off the card." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Hotel names and addresses wrap inside the booking card." }
      ]
    },
    {
      version: "2.1.0",
      date: "2026-10-28",
      title: "Crew check-in",
      changes: [
        { type: "new", text: "Crew members can check in with one tap when they reach each stop." },
        { type: "new", text: "A short summary shows who has checked in and who has not." },
        { type: "improve", text: "Flight number detection now covers more airlines." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Check-in buttons stay visible after the chat scrolls." },
        { client: "Telegram Web K", status: "works", text: "The crew list wraps without a horizontal scrollbar." }
      ]
    },
    {
      version: "2.0.2",
      date: "2026-10-06",
      title: "Bookings with images",
      changes: [
        { type: "fix", text: "Booking screenshots now read the confirmation code and dates." },
        { type: "fix", text: "The plan card no longer jumps to the top when a new stay is added." },
        { type: "security", text: "Booking images are deleted after the plan is saved. Only trip details stay in the chat." },
        { type: "web", text: "Fixed the page jump in Telegram Web A after an image was added to a plan." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Adding a booking no longer scrolls the chat back to the start." }
      ]
    }
  ],

  coinwise: [
    {
      version: "1.4.5",
      date: "2026-12-06",
      title: "Renewal alerts you can trust",
      changes: [
        { type: "fix", text: "Yearly subscriptions no longer send a reminder every month." },
        { type: "fix", text: "A cancelled subscription now stops all future reminders." },
        { type: "improve", text: "Totals show the monthly cost and the yearly cost side by side." },
        { type: "web", text: "Fixed reminder buttons that stacked one per row in Telegram Web A after the layout change." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Reminder buttons now sit in one row under the card." },
        { client: "Telegram Web K", status: "fixed", text: "The reminder card is no longer hidden behind the bottom bar." }
      ]
    },
    {
      version: "1.4.0",
      date: "2026-11-15",
      title: "Renewal calendar",
      changes: [
        { type: "new", text: "See all renewals for the next 30 days in one calendar card." },
        { type: "new", text: "Add any subscription by typing its name and price." },
        { type: "improve", text: "Receipt emails are now read for more services and currencies." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "The calendar card scrolls inside the chat without moving the page." },
        { client: "Telegram Web K", status: "works", text: "Prices stay aligned in a table on desktop widths." }
      ]
    },
    {
      version: "1.3.2",
      date: "2026-10-24",
      title: "Cleaner totals",
      changes: [
        { type: "fix", text: "Currency conversion in summaries now uses the rate for the receipt date." },
        { type: "fix", text: "Forwarding a receipt no longer adds the same subscription twice." },
        { type: "web", text: "Fixed the summary card that was clipped in Telegram Web K on narrow windows." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Summary rows wrap inside the card at 320 px and wider." }
      ]
    },
    {
      version: "1.3.0",
      date: "2026-10-03",
      title: "Shared household budgets",
      changes: [
        { type: "new", text: "Share one budget list with a family or a group of roommates." },
        { type: "new", text: "Set quiet hours so reminders only arrive in the morning or evening." },
        { type: "security", text: "Bank card numbers on receipts are hidden after the price is read." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Budget cards fit the chat column after the composer resize." },
        { client: "Telegram Web K", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  relay: [
    {
      version: "3.0.0",
      date: "2026-12-10",
      title: "Approve from the chat",
      changes: [
        { type: "new", text: "Approve or request changes on a pull request right from the card." },
        { type: "new", text: "Re-run a failed job without opening the code host." },
        { type: "improve", text: "Alerts for the same repo are grouped into one card per hour." },
        { type: "web", text: "Fixed log previews that overlapped the card buttons in Telegram Web A after the layout change." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Log previews scroll inside the card without covering the action buttons." },
        { client: "Telegram Web K", status: "fixed", text: "Long repo names and branch names now wrap inside the alert card." }
      ]
    },
    {
      version: "2.6.1",
      date: "2026-11-20",
      title: "No duplicate alerts",
      changes: [
        { type: "fix", text: "Reconnecting the service no longer repeats the last alert." },
        { type: "fix", text: "A muted service stays muted after a server restart." },
        { type: "web", text: "In Telegram Web K on narrow windows, the inline log preview is cut off. Use the Open logs button to see the full log." }
      ],
      web: [
        { client: "Telegram Web K", status: "limited", text: "On windows under 360 px, the inline log preview is clipped. Open logs works as expected. A fix is planned." },
        { client: "Telegram Web A", status: "works", text: "Inline log preview and Open logs both fit the chat column." }
      ]
    },
    {
      version: "2.6.0",
      date: "2026-10-29",
      title: "Mute one service for an hour",
      changes: [
        { type: "new", text: "Mute a noisy service for one hour, eight hours, or until tomorrow." },
        { type: "improve", text: "Failing test names now show at the top of each alert." },
        { type: "fix", text: "Fixed an alert that was sent twice when a job failed and then passed." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Mute buttons fit in one row on desktop widths." },
        { client: "Telegram Web K", status: "works", text: "Alert cards stay readable in the compact chat layout." }
      ]
    },
    {
      version: "2.5.0",
      date: "2026-10-07",
      title: "Pull request review cards",
      changes: [
        { type: "new", text: "New pull requests and review requests now get their own card." },
        { type: "new", text: "Open the changed files in one tap." },
        { type: "security", text: "Connections to code hosts can be removed at any time from the setup card. Removing one deletes its stored access token." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Review cards keep their buttons visible when the composer grows." },
        { client: "Telegram Web K", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  loop: [
    {
      version: "1.7.1",
      date: "2026-12-12",
      title: "Notes stay apart from replies",
      changes: [
        { type: "fix", text: "Internal notes no longer show up in the customer draft." },
        { type: "fix", text: "A ticket keeps its owner after a teammate is removed from the chat." },
        { type: "improve", text: "Quick replies are sorted by how often your team uses them." },
        { type: "web", text: "Fixed ticket card buttons that overlapped in Telegram Web A after the layout change." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Reply and Note buttons now sit on separate rows below the ticket text." },
        { client: "Telegram Web K", status: "fixed", text: "The customer reply box is no longer hidden behind the composer." }
      ]
    },
    {
      version: "1.7.0",
      date: "2026-11-22",
      title: "Waiting on the customer",
      changes: [
        { type: "new", text: "Set a ticket to Waiting on customer and get a nudge when no reply arrives in two days." },
        { type: "new", text: "Save short quick replies that anyone on the team can send." },
        { type: "improve", text: "The reply time counter now skips weekends and quiet hours." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Status buttons fit the chat column after the composer height change." },
        { client: "Telegram Web K", status: "works", text: "Quick reply chips wrap to a second row when needed." }
      ]
    },
    {
      version: "1.6.2",
      date: "2026-11-04",
      title: "Tags that fit",
      changes: [
        { type: "fix", text: "Reassigning a ticket no longer drops the new owner." },
        { type: "fix", text: "A closed ticket stays closed when a customer writes again in the same thread." },
        { type: "web", text: "Tag chips now wrap instead of spilling out of the ticket card in Telegram Web K." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Tag chips wrap inside the card at 320 px and wider." }
      ]
    },
    {
      version: "1.6.0",
      date: "2026-10-13",
      title: "Team notes and status updates",
      changes: [
        { type: "new", text: "Write a private note on a ticket that only your team can see." },
        { type: "new", text: "Post a short status update to the customer when the ticket moves forward." },
        { type: "improve", text: "Tickets past their due time show first in the list." },
        { type: "security", text: "The support inbox connection can be removed from the setup card at any time. Removing it stops all ticket access." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Private notes show with a clear label so they are not sent by mistake." },
        { client: "Telegram Web K", status: "works", text: "Tested in the web app and the desktop client." }
      ]
    }
  ],

  lingo: [
    {
      version: "2.8.0",
      date: "2026-12-12",
      title: "Whole-thread translation",
      changes: [
        { type: "new", text: "Translate the last 20 messages in a thread as one short digest." },
        { type: "new", text: "Choose a tone for replies: casual, formal, or short." },
        { type: "improve", text: "Translated text keeps names, links, and numbers exactly as written." },
        { type: "web", text: "Fixed the language picker that moved under the text box in Telegram Web A after the composer resize." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "The language picker stays above the composer and fits the chat column." },
        { client: "Telegram Web K", status: "fixed", text: "Long translated messages are no longer clipped inside the reply bubble." }
      ]
    },
    {
      version: "2.7.2",
      date: "2026-11-25",
      title: "Clean punctuation in every language",
      changes: [
        { type: "fix", text: "Spanish question marks are no longer doubled at the start of a sentence." },
        { type: "fix", text: "Arabic and Hebrew text now keeps punctuation on the correct side." },
        { type: "web", text: "Fixed the copy button that covered the first line of translated text in Telegram Web K." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "The copy button now sits beside the label row, not over the text." }
      ]
    },
    {
      version: "2.7.0",
      date: "2026-11-06",
      title: "Original and translation side by side",
      changes: [
        { type: "new", text: "Show the original message under each translation with one tap." },
        { type: "new", text: "Detect the message language and skip messages that are already in your language." },
        { type: "fix", text: "Quoted replies now translate the quoted message, not the one above it." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "Long translated messages scroll inside the card without moving the page." },
        { client: "Telegram Web K", status: "works", text: "The original and translation toggle fits in one row." }
      ]
    },
    {
      version: "2.6.1",
      date: "2026-10-16",
      title: "Short replies and emoji",
      changes: [
        { type: "fix", text: "Messages with only emoji are no longer skipped." },
        { type: "improve", text: "Language detection is faster on long messages." },
        { type: "web", text: "Translated bubbles now fit the compact chat layout in Telegram Web K." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Short translated bubbles no longer stretch to full width." }
      ]
    }
  ],

  nudge: [
    {
      version: "1.5.0",
      date: "2026-12-07",
      title: "Quiet hours and waiting on you",
      changes: [
        { type: "new", text: "Set quiet hours so reminders only arrive when your work day starts." },
        { type: "new", text: "The waiting-on-you list shows every follow-up you owe someone this week." },
        { type: "improve", text: "Snooze now offers 15 minutes, one hour, and tomorrow morning." },
        { type: "web", text: "Fixed reminder buttons that shifted under the card in Telegram Web A after the layout change." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "Done and Snooze buttons stay inside the reminder card." },
        { client: "Telegram Web K", status: "fixed", text: "The date picker no longer opens partly off screen on narrow windows." }
      ]
    },
    {
      version: "1.4.1",
      date: "2026-11-19",
      title: "No double reminders",
      changes: [
        { type: "fix", text: "Reminders no longer repeat after the server restarts." },
        { type: "fix", text: "Marking a reminder Done now cancels its next repeat." },
        { type: "web", text: "Fixed the reminder card that was clipped at the bottom in Telegram Web K." }
      ],
      web: [
        { client: "Telegram Web K", status: "fixed", text: "Reminder cards fit above the bottom bar at 320 px and wider." }
      ]
    },
    {
      version: "1.4.0",
      date: "2026-10-29",
      title: "Snooze to a chosen day",
      changes: [
        { type: "new", text: "Snooze a reminder to any day and time you pick." },
        { type: "new", text: "Natural time phrases now work, such as next Monday at 9 or in two hours." },
        { type: "improve", text: "The waiting-on-you list sorts by the oldest follow-up first." }
      ],
      web: [
        { client: "Telegram Web A", status: "works", text: "The snooze picker opens in a card that fits the chat column." },
        { client: "Telegram Web K", status: "works", text: "Snooze buttons stay in one row on desktop widths." }
      ]
    },
    {
      version: "1.3.2",
      date: "2026-10-10",
      title: "Midnight and weekend fixes",
      changes: [
        { type: "fix", text: "Reminders set for tomorrow at 00:30 now land on the right day." },
        { type: "fix", text: "Weekend repeat schedules no longer skip Sunday." },
        { type: "web", text: "Fixed the calendar that opened behind the chat header in Telegram Web A." }
      ],
      web: [
        { client: "Telegram Web A", status: "fixed", text: "The calendar now opens above the card and stays in view." }
      ]
    }
  ]
};

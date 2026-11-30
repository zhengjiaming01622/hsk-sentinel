# Submission checklist — HSK Chain Horizon Hackathon · Seoul (Track 1)

Deadline: **2026-12-03 12:00 CST (13:00 KST)**. Late submissions are rejected
automatically (DoraHacks event page). Submit from the DoraHacks project page:
https://dorahacks.io/hackathon/hskchainseoul/detail

## Required (DoraHacks standard + event page)

- [ ] DoraHacks account + team registered for the Seoul hackathon (user's
      DoraHacks account `zhengjiaming01622` already exists — verify it can
      create a BUIDL for this event)
- [ ] Project (BUIDL) created on the event page, Track 1 selected
- [ ] Public GitHub repo link (repo must be created + pushed; code built or
      rebuilt during the hackathon, 20 Nov–3 Dec)
- [ ] Demo video (aim ~3 min): live loop reading a real pool, one full
      decision trace (premium -> size -> risk check -> paper trade), chat
      Q&A (`status` / `why WETH` / `set size`), testnet swap tx on screen
- [ ] Testnet deployment: agent loop + (stretch) vault contract, with
      explorer links (testnet-explorer.hskchain.net)
- [ ] README in repo: what it does, how to run, architecture, risks
      (this repo's README is the draft)
- [ ] Project description on DoraHacks: problem -> solution -> what is
      verifiably real (pool addresses, tx links, measured premiums)

## Verify on the DoraHacks submit form (Day 1 — the event page text does not
## spell out the field list; do not assume)

- [ ] Exact required fields (repo URL? video URL? live demo URL? contract
      addresses? team members?)
- [ ] Whether a pitch deck is required in addition to the video
- [ ] "Officially recommended products/frameworks" list (bonus points) —
      check whether HSKSwap / a specific SDK is named

## Demo Day (5 Dec, Seoul)

- [ ] Selected teams pitch live; outside-Korea teams may present online
- [ ] In-person pitching gets priority for demo selection — we are remote,
      so the submission must stand on its own
- [ ] Winner announcement 6 Dec; prizes within 14 working days; **winners
      must deploy on mainnet to claim** (post-win step, not part of this
      submission)

## Do NOT submit

- Mainnet deployment or mainnet private keys (not required, not now)
- Any claim the agent is profitable: report measured premiums, fee math,
  and paper results only — Avow's own public replay shows one-sided
  strategies lose after fees, and judges will check

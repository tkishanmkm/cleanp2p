export interface P2PGuideRefSource {
  label: string;
  url: string;
}

export interface P2PScamGuideSpec {
  slug: string;
  titleKey: string;
  descKey: string;
  badgeText: string;
  lastReviewed: string;
  whatIs: string;
  howAppears: string;
  buyerSees: string;
  sellerSees: string;
  howToAvoid: string[];
  whatIfOccurs: string[];
  howToReport: string;
  evidenceToPreserve: string[];
  supportCanAndCannot: string;
  references: P2PGuideRefSource[];
}

export const P2P_GUIDE_LAST_REVIEWED = '2026-12-17';

export const P2P_OFFICIAL_SOURCES: P2PGuideRefSource[] = [
  { label: 'Binance P2P: How to Avoid Scams & Fraud', url: 'https://www.binance.com/en/support/faq/detail/360043895111' },
  { label: 'Binance India: P2P Safe Trading Tips', url: 'https://www.binance.com/en-IN/support/faq/detail/360041066751' },
  { label: 'Binance: Proof of Payment & Fake Receipt Prevention', url: 'https://www.binance.com/en/support/faq/detail/5e9f3b787b164524815a27e0d830d7f8' },
  { label: 'Binance: P2P Appeals & Dispute Evidence', url: 'https://www.binance.com/en/support/faq/detail/03a0b16b35344e72b308aea70888311c' },
  { label: 'Bybit: P2P Advertiser Requirements', url: 'https://www.bybit.com/en/help-center/article/Requirements-and-Benefits-to-Become-P2P-Advertisers' },
  { label: 'Bybit: How to Avoid Crypto P2P Scams', url: 'https://www.bybit.com/en/help-center/article/How-to-Avoid-Crypto-P2P-Scams' },
  { label: 'Bybit: Cancellations & Completion Rate', url: 'https://www.bybit.com/en/help-center/article/How-to-Cancel-Your-P2P-Orders-and-Manage-Your-Completion-Rate' },
  { label: 'Bybit: Common P2P Dispute Scenarios', url: 'https://www.bybit.com/en/help-center/article/Common-P2P-Dispute-scenarios-and-Solutions-for-Canceled-Completed-Orders' },
  { label: 'Bitget: P2P Risk & Anti-Scam Safety', url: 'https://www.bitget.com/support/articles/12560603813460' },
  { label: 'Bitget: Advertiser Rules & Appeals', url: 'https://www.bitget.com/support/articles/12560603887227' },
  { label: 'NPCI (India): UPI & Digital Fraud Awareness', url: 'https://www.npci.org.in/fraud-awareness' },
  { label: 'RBI (India): Press Release on Digital Payment Frauds', url: 'https://www.rbi.org.in/SCRIPTs/BS_PressReleaseDisplay.aspx?prid=64062' },
];

export const P2P_SCAM_AND_POLICY_GUIDES: P2PScamGuideSpec[] = [
  {
    slug: 'fake-payment-proof',
    titleKey: 'p2pGuides.g_fake_title',
    descKey: 'p2pGuides.g_fake_desc',
    badgeText: 'Scam Defense • Payment Proof',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'Attackers fabricate bank transfer screenshots, edit transaction timestamps, spoof SMS bank credit alerts, or reuse a genuine UTR/reference number from an older or unrelated order to pressure the crypto seller into releasing escrow prematurely.',
    howAppears: 'Immediately after opening the trade, the attacker clicks "I have paid", uploads an edited PDF/screenshot or posts an IMPS/UPI SMS image in chat, and demands urgent release claiming a banking delay.',
    buyerSees: 'Honest buyers may see sellers asking for direct bank verification or waiting for IMPS/NEFT settlement before release — this is normal protective behavior, not hostility.',
    sellerSees: 'You receive an urgent "Paid" status notification plus a receipt image or copied UTR string, while your official bank mobile app still shows no settled credit.',
    howToAvoid: [
      'Open your official banking app or internet banking portal independently (never via chat links) and confirm your available ledger balance actually increased by the exact order amount.',
      'Use the WAYONES Payment Proof Reference check inside the trade room to detect duplicate UTR numbers or previously used receipt hashes across orders.',
      'Never rely on SMS notifications, forwarded WhatsApp/email receipts, or static images as settlement proof.',
    ],
    whatIfOccurs: [
      'Do NOT click Release Crypto. Keep escrow locked inside WAYONES.',
      'Inform the counterparty in trade chat that your bank shows no settled credit and request an unedited bank statement video proof.',
      'Open an official Dispute if payment remains unverified after the payment window closes.',
    ],
    howToReport: 'Use the Dispute / Report button inside the active trade room or run the Payment Proof Duplicate check.',
    evidenceToPreserve: [
      'Unedited screen recording logging into your official banking app showing the full transaction list around the trade timestamp.',
      'Exported bank statement PDF covering the exact trade window.',
      'Copies of any forged receipt or UTR string pasted into trade chat.',
    ],
    supportCanAndCannot: 'WAYONES moderators can keep escrow frozen during arbitration, inspect independent bank video proof, flag duplicate UTRs, and restrict fraudulent accounts. WAYONES cannot reverse settled off-platform bank transfers or force a release without verified settlement.',
    references: [P2P_OFFICIAL_SOURCES[0], P2P_OFFICIAL_SOURCES[2], P2P_OFFICIAL_SOURCES[5]],
  },
  {
    slug: 'third-party-payments',
    titleKey: 'p2pGuides.g_third_title',
    descKey: 'p2pGuides.g_third_desc',
    badgeText: 'Scam Defense • KYC Name Match',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'Third-party payment occurs when the bank or UPI account sending fiat belongs to a different legal person than the verified WAYONES trade buyer.',
    howAppears: 'The buyer claims their daily limit was reached or asks to pay via a friend, spouse, business partner, or customer account.',
    buyerSees: 'Never ask another person to transfer funds on your behalf; legitimate sellers will reject unverified third-party remittances.',
    sellerSees: 'Money arrives in your bank account, but the sender name on your bank statement does not match the counterparty verified full name displayed on WAYONES.',
    howToAvoid: [
      'Strict policy: prohibit paying from or accepting fiat from any third-party account unless an explicitly approved WAYONES exception applies.',
      'Verify the payer legal name in your live banking ledger before releasing crypto.',
      'Only share minimal trade-required payment details inside WAYONES chat.',
    ],
    whatIfOccurs: [
      'Hold crypto release immediately and do NOT refund the money to an unrelated third bank account.',
      'Open a WAYONES dispute recording the sender-name mismatch so moderators can trace origin and authorize safe return to the original remitting account if warranted.',
    ],
    howToReport: 'Select Payer-Name Mismatch / Third-Party Payment inside the trade dispute dialog.',
    evidenceToPreserve: [
      'Bank transaction details showing the actual remitting account holder name, account suffix, timestamp, and UTR.',
      'Chat messages where the counterparty admitted or asked for a third-party sender.',
    ],
    supportCanAndCannot: 'Moderators can verify KYC identity mismatch, pause escrow release, and mediate refund-to-origin evidence. Moderators cannot force a seller to keep third-party funds exposed to cyber-lien recalls.',
    references: [P2P_OFFICIAL_SOURCES[0], P2P_OFFICIAL_SOURCES[1], P2P_OFFICIAL_SOURCES[7]],
  },
  {
    slug: 'triangle-scams',
    titleKey: 'p2pGuides.g_tri_title',
    descKey: 'p2pGuides.g_tri_desc',
    badgeText: 'Scam Defense • MITM / Proxy',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'In a triangle scam, a criminal sits between two genuine victims: listing cheap crypto or fake goods off-platform, collecting the real WAYONES seller bank details, and directing a third victim to send money directly into the WAYONES seller account.',
    howAppears: 'The counterparty stalls in chat to relay your UPI/bank coordinates elsewhere, or urges you to ignore a different payer name or unusual bank remark.',
    buyerSees: 'Off-platform buyers think they are paying an external merchant for another service while actually funding a criminal P2P trade.',
    sellerSees: 'Your bank receives the right amount from an unrelated stranger while your WAYONES buyer never transfers from their own KYC account.',
    howToAvoid: [
      'Enforce strict counterparty name matching on every fiat receipt.',
      'Request an in-chat order acknowledgment showing the payer own bank remark/order ID without crypto keywords.',
      'Reject third-party transfers immediately before releasing escrow.',
    ],
    whatIfOccurs: [
      'Do NOT release escrow. Place the trade in Dispute immediately.',
      'Preserve the remitter bank information so you and your bank/authorities know where the third-party money came from.',
    ],
    howToReport: 'Open a Dispute inside the trade room and flag Suspected Triangle / Proxy Scam.',
    evidenceToPreserve: [
      'Full bank credit alert and statement showing originating bank name/IFSC/remitter details.',
      'Trade chat timestamps and delays.',
    ],
    supportCanAndCannot: 'WAYONES can hold escrow, suspend proxy scammers, and preserve logs for lawful investigations. WAYONES cannot stop an unrelated bank cyber-complaint if a seller previously accepted unverified third-party money.',
    references: [P2P_OFFICIAL_SOURCES[5], P2P_OFFICIAL_SOURCES[8], P2P_OFFICIAL_SOURCES[10]],
  },
  {
    slug: 'payment-reversals-and-mule-risk',
    titleKey: 'p2pGuides.g_rev_title',
    descKey: 'p2pGuides.g_rev_desc',
    badgeText: 'Risk Warning • Bank Freeze & Mules',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'Ill-informed traders assume UPI/IMPS payments are irreversible, or fall into "easy commission" money-mule schemes receiving tainted proceeds and forwarding crypto. In reality, banks and cybercrime agencies distinguish commercial payment disputes, bank recall requests, operational holds, and law-enforcement lien freezes.',
    howAppears: 'Counterparty uses stolen funds or asks you to receive fiat from multiple strangers for a "commission". Days later your bank freezes or places a lien on the account.',
    buyerSees: 'Never split orders through unverified middlemen or buy using borrowed bank accounts.',
    sellerSees: 'Suspicious multiple credits from unrelated individuals or rushed requests to ignore KYC verification.',
    howToAvoid: [
      'Distinguish settlement finality from legal recourse: never assume a bank transfer shields tainted proceeds.',
      'Accept payments only from KYC-matched counterparties and maintain clear trade invoices/history.',
      'Refuse any job or offer paying you commissions to receive third-party fiat transfers.',
    ],
    whatIfOccurs: [
      'Cooperate transparently with your bank and retain your official WAYONES trade receipts/statements.',
      'Report suspected money-mule behavior immediately to WAYONES Risk & Compliance.',
    ],
    howToReport: 'Report inside trade chat Dispute or via WAYONES Support Ticket referencing the Trade ID.',
    evidenceToPreserve: [
      'Official bank notice/lien reference number, WAYONES Trade ID PDF/summary, and chat history.',
    ],
    supportCanAndCannot: 'WAYONES provides immutable trade audit logs and escalates mule networks; WAYONES cannot override bank holds or law-enforcement cyber freezes.',
    references: [P2P_OFFICIAL_SOURCES[10], P2P_OFFICIAL_SOURCES[11], P2P_OFFICIAL_SOURCES[8]],
  },
  {
    slug: 'cancellation-scams',
    titleKey: 'p2pGuides.g_cancel_title',
    descKey: 'p2pGuides.g_cancel_desc',
    badgeText: 'Scam Defense • Post-Pay Cancel',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'An abusive seller pressures a buyer who has already transferred fiat to cancel the order (claiming account limit error, maintenance, or fake "mutual cancel for faster refund") so escrow unlocks back to the seller immediately.',
    howAppears: 'After the buyer transfers payment, the seller messages in chat claiming their bank rejected the money or demanding cancel first so they can refund later.',
    buyerSees: 'Urgency or guilt pressure asking you to click Cancel Order right after you sent fiat.',
    sellerSees: 'Honest sellers never ask a buyer who already paid to cancel; they either release after confirming receipt or open a dispute if payment never arrived.',
    howToAvoid: [
      'NEVER cancel a trade once fiat money leaves your bank or UPI app.',
      'Always click "I have paid" immediately after transferring so auto-expiry cannot unlock escrow behind your back.',
      'Never sign or agree to fake "mutual cancellation" promises off-platform.',
    ],
    whatIfOccurs: [
      'Keep "I have paid" active and immediately click Open Dispute with your official bank UTR receipt.',
      'Report any seller pressuring you to cancel after paying so WAYONES enforces seller-responsibility penalties.',
    ],
    howToReport: 'Click Open Dispute directly on the trade page.',
    evidenceToPreserve: [
      'Timestamped bank transfer receipt / UTR reference proving funds exited before cancellation pressure started.',
      'Screenshots of the seller urging cancellation in trade chat.',
    ],
    supportCanAndCannot: 'WAYONES enforces post-payment locks so marked-paid orders cannot be casually cancelled by participants and moderators can release escrow upon verified payment proof.',
    references: [P2P_OFFICIAL_SOURCES[0], P2P_OFFICIAL_SOURCES[6], P2P_OFFICIAL_SOURCES[7]],
  },
  {
    slug: 'impersonation-and-phishing',
    titleKey: 'p2pGuides.g_imp_title',
    descKey: 'p2pGuides.g_imp_desc',
    badgeText: 'Scam Defense • Impersonation',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'Scammers impersonate WAYONES moderators, admin accounts, or automated "escrow bots" on Telegram, WhatsApp, email, or even inside chat, tricking users into releasing funds, clicking phishing domains, sharing OTPs, or installing AnyDesk/TeamViewer.',
    howAppears: 'The counterparty drops a Telegram/WhatsApp handle for "faster VIP trade" or shares a cloned link claiming you must re-verify KYC or approve an automated escrow bot.',
    buyerSees: 'Fake off-platform payment portals asking for card OTP, netbanking credentials, or wallet seeds.',
    sellerSees: 'Fake system/moderator emails or messages claiming "Payment Verified by WAYONES Escrow Bot — Release Now".',
    howToAvoid: [
      'Keep all communication inside official WAYONES trade chat (`wayones.onrender.com`).',
      'WAYONES system messages are cryptographically isolated server-side and can NEVER instruct you to ignore your own bank ledger or reveal OTPs/passwords/private keys.',
      'Never install remote-access software (AnyDesk, TeamViewer, RustDesk, QuickSupport) for any counterparty or caller.',
    ],
    whatIfOccurs: [
      'Close the external app immediately, revoke AnyDesk/TeamViewer permissions, change your WAYONES and email passwords, and verify 2FA.',
      'Open an urgent Dispute in the trade room without releasing coins.',
    ],
    howToReport: 'Use Dispute + Support Report Security Incident immediately.',
    evidenceToPreserve: [
      'Exact chat messages containing external links, phone numbers, or impersonation handles.',
    ],
    supportCanAndCannot: 'Moderators verify true server system messages and freeze impersonator accounts, but cannot restore devices compromised via user-approved remote-access sessions.',
    references: [P2P_OFFICIAL_SOURCES[0], P2P_OFFICIAL_SOURCES[5], P2P_OFFICIAL_SOURCES[10]],
  },
  {
    slug: 'overpayment-refund-scams',
    titleKey: 'p2pGuides.g_over_title',
    descKey: 'p2pGuides.g_over_desc',
    badgeText: 'Scam Defense • Overpayment',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'The buyer deliberately sends slightly more than the agreed fiat amount or splits payment across multiple random accounts, then asks you to refund the "extra" to a completely different third bank account (laundering stolen funds through you).',
    howAppears: 'You receive two or more small UPI/IMPS credits totaling more than the order, and the buyer says "oops, sent double from my brother app — please send excess to my other UPI ID".',
    buyerSees: 'Always send the exact single agreed fiat total from your own verified bank account in one transfer.',
    sellerSees: 'Higher credit or multiple fragmented transfers followed by polite requests to forward excess fiat to a fresh beneficiary.',
    howToAvoid: [
      'Never send any refund to an unrelated third-party account or UPI ID.',
      'Reject split payments across unrelated names.',
    ],
    whatIfOccurs: [
      'Hold crypto release and place the trade into Dispute.',
      'Refund excess ONLY via official bank reversal channels back to the exact originating source account under documented dispute guidance.',
    ],
    howToReport: 'Open Dispute and select Overpayment / Split-Payment Fraud.',
    evidenceToPreserve: [
      'Complete bank statement lines for every fragmented credit and originating VPA/account.',
    ],
    supportCanAndCannot: 'Moderators document overpayment disputes and safeguard locked crypto while legitimate source-bound resolution occurs.',
    references: [P2P_OFFICIAL_SOURCES[0], P2P_OFFICIAL_SOURCES[7], P2P_OFFICIAL_SOURCES[8]],
  },
  {
    slug: 'upi-fraud',
    titleKey: 'p2pGuides.g_upi_title',
    descKey: 'p2pGuides.g_upi_desc',
    badgeText: 'India Safety • UPI PIN & QR',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'In India UPI scams, fraudsters trick sellers (who expect to RECEIVE money) into entering their UPI PIN by sending a UPI Collect Request disguised as a refund/prize or a QR code disguised as "scan to receive payout".',
    howAppears: 'Buyer claims bank transfer failed and sends a UPI collect popup ("Approve to credit INR 25,000") or sends a WhatsApp QR asking you to scan and type your PIN.',
    buyerSees: 'When paying via UPI, enter your UPI PIN ONLY to DEBIT your own account to the seller published verified UPI ID.',
    sellerSees: 'You never receive money by scanning a QR code or typing a UPI PIN — approving a collect request DEBITS your bank account immediately.',
    howToAvoid: [
      'Remember NPCI cardinal rule: UPI PIN is ONLY for sending money, NEVER for receiving money.',
      'Decline and block unexpected UPI Collect Requests immediately.',
      'Never install screen-sharing apps while accessing UPI or netbanking.',
    ],
    whatIfOccurs: [
      'Immediately call India National Cyber Crime Helpline 1930 / file on cybercrime.gov.in and freeze UPI via your issuing bank.',
      'Report the counterparty on WAYONES immediately so we lock escrow and ban the attacker.',
    ],
    howToReport: 'Open Dispute immediately and alert Support with the fraudulent UPI ID/VPA.',
    evidenceToPreserve: [
      'Screenshots of the fraudulent UPI collect request, attacker VPA (`@bank`), and WAYONES trade chat.',
    ],
    supportCanAndCannot: 'WAYONES immediately halts open crypto trades and preserves attacker records for NPCI/bank/law enforcement. Only your bank / NPCI / law enforcement can act on off-platform UPI debits.',
    references: [P2P_OFFICIAL_SOURCES[10], P2P_OFFICIAL_SOURCES[11], P2P_OFFICIAL_SOURCES[1]],
  },
  {
    slug: 'evidence-and-appeals',
    titleKey: 'p2pGuides.g_evid_title',
    descKey: 'p2pGuides.g_evid_desc',
    badgeText: 'Disputes & Fair Appeals',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'A clear walkthrough on collecting tamper-evident proof for disputes and appealing unfair strikes or cooldowns without fear of retaliation.',
    howAppears: 'If a payment dispute arises or an advertiser/buyer believes a non-response strike or at-fault cancellation was triggered by platform/bank outage or buyer no-show.',
    buyerSees: 'Submitting clean bank PDFs and continuous app-login recordings resolves disputes dramatically faster.',
    sellerSees: 'Proving you answered within deadlines, escalated KYC mismatch honestly, or suffered a genuine bank outage lets moderators reverse unfair penalties.',
    howToAvoid: [
      'Keep all payment receipts, UTRs, and chat clarifications directly inside WAYONES.',
      'Never crop timestamps, hide sender names, or upload edited images.',
    ],
    whatIfOccurs: [
      'Upload your official bank PDF + unedited screen video in Dispute chat, or click Submit Appeal in My Ads / P2P Safety Status.',
    ],
    howToReport: 'Use Dispute upload for trade funds; use Submit Appeal (`/api/p2p/appeals`) for responsibility strikes or cooldowns.',
    evidenceToPreserve: [
      'Unedited video recording starting from phone home screen -> opening bank app -> transaction detail -> UTR.',
      'Bank downtime alerts or error screenshots if claiming bank outage.',
    ],
    supportCanAndCannot: 'Filing a legitimate appeal NEVER penalizes your reputation. Moderators uphold genuine appeals and restore affected completion metrics/cooldowns atomically.',
    references: [P2P_OFFICIAL_SOURCES[3], P2P_OFFICIAL_SOURCES[7], P2P_OFFICIAL_SOURCES[9]],
  },
  {
    slug: 'advertiser-rules-and-limits',
    titleKey: 'p2pGuides.g_rules_title',
    descKey: 'p2pGuides.g_rules_desc',
    badgeText: 'Platform Policy • Limits & Strikes',
    lastReviewed: P2P_GUIDE_LAST_REVIEWED,
    whatIs: 'WAYONES enforces balanced anti-spam and reliability rules so liquidity stays responsive, spam listings cannot flood orderbooks, and active trades stay focused.',
    howAppears: 'Accounts experience an atomic limit of 3 active P2P trades simultaneously, automatic capacity pausing at 3/3 (with automatic restoration ONLY when active trades drop below 3 and no manual/admin pause exists), max 3 active ads per asset/fiat/direction pair, and verified 3-strike penalties for confirmed seller non-response.',
    buyerSees: 'Three at-fault buyer cancellations within 24h (or repeated consecutive unpaid timeouts) trigger a 24h buy-side cooldown. No-fault or platform outages NEVER count.',
    sellerSees: 'Offline ad-opening protection (`record_ad_offline_open_attempt`) pauses an unresponsive offline ad separately from the 3-strike seller non-response rule (3 confirmed order failures in 7 days -> 6h cooldown; 2nd in 30d -> 12h; 3rd -> 24h + admin review). Advertisers also maintain an 80% 30-day completion floor after 5 valid orders.',
    howToAvoid: [
      'Pause ads manually whenever you step away so buyers do not trigger offline pauses or missed deadlines.',
      'Focus on completing active orders cleanly rather than holding >3 stalled orders.',
    ],
    whatIfOccurs: [
      'Your P2P Safety Banner shows active trade counts, exact start and expiry times, paused reasons, and a direct Appeal button — existing active trades always remain open for completion or dispute resolution.',
    ],
    howToReport: 'Use Submit Appeal in the P2P Safety Banner or contact Support with your Restriction ID.',
    evidenceToPreserve: [
      'Trade timestamps, chat replies, and bank maintenance screenshots if appealing a strike.',
    ],
    supportCanAndCannot: 'Moderators verify event responsibility logs and restore capacity/reputation when platform outages, buyer no-shows, or KYC mismatches caused cancellation.',
    references: [P2P_OFFICIAL_SOURCES[4], P2P_OFFICIAL_SOURCES[6], P2P_OFFICIAL_SOURCES[9]],
  },
];

export function getP2PScamGuideBySlug(slug: string): P2PScamGuideSpec | undefined {
  return P2P_SCAM_AND_POLICY_GUIDES.find((g) => g.slug === slug);
}

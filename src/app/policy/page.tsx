import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { LegalDocumentBanner } from '@/components/legal/legal-document-banner';
import Link from "next/link";
import { Shield, Lock, FileText, AlertTriangle, Eye, CheckCircle2 } from "lucide-react";
import { LocalizedText } from '@/components/i18n/localized-text';

export const metadata = {
  title: "Privacy Notice",
  description: "Learn how Wayones protects your personal data, identity verification, trading activity, and platform security.",
};

export default function PolicyPage() {
  return (
    <div className="flex flex-col min-h-screen bg-slate-50 dark:bg-[#07090e] text-slate-900 dark:text-slate-100 transition-colors">
      <Header />
      <main className="flex-grow container mx-auto px-4 py-12 md:py-16 max-w-4xl">
        <div className="legal-document-content min-w-0 w-full bg-white dark:bg-[#0f1423] border border-slate-200 dark:border-[#1e2640] rounded-2xl p-6 sm:p-10 shadow-sm space-y-10">
          
          <LegalDocumentBanner
            document="privacy"
            effectiveDate="January 1, 2026"
            lastUpdated="September 9, 2026"
          />

          {/* Preamble */}
          <div className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <p>
              {<LocalizedText value={"\r\n              Wayones™ (&ldquo;"} />}<strong>{<LocalizedText value={"Wayones"} />}</strong>{<LocalizedText value={",&rdquo; &ldquo;"} />}<strong>{<LocalizedText value={"we"} />}</strong>{<LocalizedText value={",&rdquo; &ldquo;"} />}<strong>{<LocalizedText value={"us"} />}</strong>{<LocalizedText value={",&rdquo; or &ldquo;"} />}<strong>{<LocalizedText value={"our"} />}</strong>{<LocalizedText value={"&rdquo;) respects your privacy and is committed to protecting your Personal Data. This Privacy Notice explains how we collect, use, store, disclose, and protect information when you access or use the Wayones website, wallet services, P2P cryptocurrency trading platform, escrow services, marketplace, mobile applications, trade rooms, support channels, and other products, services, features, technologies, or functions made available by us (collectively, the &ldquo;"} />}<strong>{<LocalizedText value={"Services"} />}</strong>{<LocalizedText value={"&rdquo;).\r\n            "} />}</p>
            <p>
              {<LocalizedText value={"\r\n              By accessing or using the Services, you acknowledge that you have read and understood this Privacy Notice. If you do not agree with this Notice, you should not access or use the Services.\r\n            "} />}</p>
            <p>
              {<LocalizedText value={"\r\n              Our Services may vary depending on your jurisdiction, applicable laws, and regulatory requirements. The availability of a Service does not necessarily mean that all laws of your country or jurisdiction apply to Wayones or that every Service is available in every jurisdiction.\r\n            "} />}</p>
            <p>
              {<LocalizedText value={"\r\n              This Notice may be provided in different languages. To the extent permitted by applicable law, the English-language version will prevail in the event of any inconsistency.\r\n            "} />}</p>
          </div>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 1 */}
          <section className="space-y-5 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">1.</span> {<LocalizedText value={" Personal Data We Collect\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              &ldquo;"} />}<strong>{<LocalizedText value={"Personal Data"} />}</strong>{<LocalizedText value={"&rdquo; means information that identifies, relates to, describes, or can reasonably be associated with an identifiable individual.\r\n            "} />}</p>
            <p>
              {<LocalizedText value={"\r\n              We collect information that is reasonably necessary to operate, secure, and improve our Services, comply with applicable laws, prevent fraud, and facilitate P2P transactions.\r\n            "} />}</p>

            <div className="space-y-4 pl-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.1 Biographical and Identity Information"} />}</h3>
                <p className="mb-2">{<LocalizedText value={"Depending on the Services you use, we may collect:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Legal full name;"} />}</li>
                  <li>{<LocalizedText value={"Email address;"} />}</li>
                  <li>{<LocalizedText value={"Country of residence;"} />}</li>
                  <li>{<LocalizedText value={"Residential or mailing address;"} />}</li>
                  <li>{<LocalizedText value={"Date of birth;"} />}</li>
                  <li>{<LocalizedText value={"Government-issued identification information;"} />}</li>
                  <li>{<LocalizedText value={"Identification document number;"} />}</li>
                  <li>{<LocalizedText value={"Identification document type;"} />}</li>
                  <li>{<LocalizedText value={"Photographs or identity-verification images;"} />}</li>
                </ul>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.2 Account Information"} />}</h3>
                <p className="mb-2">{<LocalizedText value={"When you create or maintain a Wayones account, we may collect:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Username or unique handle;"} />}</li>
                  <li>{<LocalizedText value={"Email address;"} />}</li>
                  <li>{<LocalizedText value={"Password information, including securely stored password hashes;"} />}</li>
                  <li>{<LocalizedText value={"Profile information;"} />}</li>
                  <li>{<LocalizedText value={"Profile picture, if provided;"} />}</li>
                  <li>{<LocalizedText value={"Account creation date;"} />}</li>
                  <li>{<LocalizedText value={"Account status;"} />}</li>
                  <li>{<LocalizedText value={"Default currency;"} />}</li>
                  <li>{<LocalizedText value={"Time zone;"} />}</li>
                  <li>{<LocalizedText value={"Language preferences;"} />}</li>
                  <li>{<LocalizedText value={"Two-factor authentication (2FA) metadata;"} />}</li>
                  <li>{<LocalizedText value={"Authentication and account-security information."} />}</li>
                </ul>
                <p className="mt-2 text-xs text-amber-600 dark:text-amber-400 font-medium">{<LocalizedText value={"We do not store your password in plain text."} />}</p>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.3 KYC and Identity Verification Information"} />}</h3>
                <p className="mb-2">
                  {<LocalizedText value={"\r\n                  Where identity verification is required, Wayones may use authorized third-party identity verification providers to conduct KYC and related verification procedures.\r\n                "} />}</p>
                <p className="mb-2">{<LocalizedText value={"Depending on the verification process, information may include:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Government-issued identification documents;"} />}</li>
                  <li>{<LocalizedText value={"Legal name;"} />}</li>
                  <li>{<LocalizedText value={"Date of birth;"} />}</li>
                  <li>{<LocalizedText value={"Document number;"} />}</li>
                  <li>{<LocalizedText value={"Photographs;"} />}</li>
                  <li>{<LocalizedText value={"Facial verification information;"} />}</li>
                  <li>{<LocalizedText value={"Verification status and related compliance information."} />}</li>
                </ul>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
                  {<LocalizedText value={"\r\n                  KYC information may be processed by our identity-verification providers on our behalf and in accordance with applicable data-processing arrangements and applicable law.\r\n                "} />}</p>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.4 Trading and Account Activity"} />}</h3>
                <p className="mb-2">{<LocalizedText value={"We may collect information relating to your use of Wayones, including:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Trades initiated or completed;"} />}</li>
                  <li>{<LocalizedText value={"Trade offers;"} />}</li>
                  <li>{<LocalizedText value={"Offer terms;"} />}</li>
                  <li>{<LocalizedText value={"Trade instructions;"} />}</li>
                  <li>{<LocalizedText value={"Trade status;"} />}</li>
                  <li>{<LocalizedText value={"Escrow activity;"} />}</li>
                  <li>{<LocalizedText value={"Transaction history;"} />}</li>
                  <li>{<LocalizedText value={"Payment status;"} />}</li>
                  <li>{<LocalizedText value={"Account notifications;"} />}</li>
                  <li>{<LocalizedText value={"Account restrictions or status;"} />}</li>
                  <li>{<LocalizedText value={"Fees and charges;"} />}</li>
                  <li>{<LocalizedText value={"Dispute history;"} />}</li>
                  <li>{<LocalizedText value={"Communications with Wayones support."} />}</li>
                </ul>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.5 Wallet and Digital Asset Information"} />}</h3>
                <p className="mb-2">{<LocalizedText value={"When you use our digital-asset or escrow-related Services, we may collect:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Custodial wallet deposit addresses;"} />}</li>
                  <li>{<LocalizedText value={"Wallet balances maintained within Wayones systems;"} />}</li>
                  <li>{<LocalizedText value={"Blockchain addresses associated with transactions;"} />}</li>
                  <li>{<LocalizedText value={"Blockchain transaction hashes;"} />}</li>
                  <li>{<LocalizedText value={"Digital assets deposited or withdrawn;"} />}</li>
                  <li>{<LocalizedText value={"Deposit and withdrawal records;"} />}</li>
                  <li>{<LocalizedText value={"On-chain transaction information;"} />}</li>
                  <li>{<LocalizedText value={"Internal ledger balances;"} />}</li>
                  <li>{<LocalizedText value={"Off-chain ledger transactions;"} />}</li>
                  <li>{<LocalizedText value={"Escrow settlement records."} />}</li>
                </ul>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
                  {<LocalizedText value={"\r\n                  Blockchain transactions may be publicly visible on the relevant blockchain network and may be permanent or difficult to remove. Information recorded on a public blockchain may therefore remain accessible independently of Wayones.\r\n                "} />}</p>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2">{<LocalizedText value={"1.6 Trade Communications and Attachments"} />}</h3>
                <p className="mb-2">{<LocalizedText value={"To operate our trading and dispute-resolution systems, we may collect and retain:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"Trade-room chat messages;"} />}</li>
                  <li>{<LocalizedText value={"Messenger communications;"} />}</li>
                  <li>{<LocalizedText value={"Support communications;"} />}</li>
                  <li>{<LocalizedText value={"Trade instructions;"} />}</li>
                  <li>{<LocalizedText value={"Payment-verification receipts;"} />}</li>
                  <li>{<LocalizedText value={"Proof-of-payment files;"} />}</li>
                  <li>{<LocalizedText value={"Screenshots;"} />}</li>
                  <li>{<LocalizedText value={"Images;"} />}</li>
                  <li>{<LocalizedText value={"Documents;"} />}</li>
                  <li>{<LocalizedText value={"Other files uploaded to a trade or dispute;"} />}</li>
                  <li>{<LocalizedText value={"Communications submitted during dispute resolution."} />}</li>
                </ul>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">{<LocalizedText value={"Users should not submit unnecessary sensitive information through trade rooms, chat, support tickets, or dispute submissions."} />}</p>
              </div>

              <div className="bg-slate-50 dark:bg-[#151a2d] p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-800">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-2 flex items-center gap-2">
                  <Lock className="w-4 h-4 text-amber-500" />
                  <span>{<LocalizedText value={"1.7 Device, Technical, and Security Information"} />}</span>
                </h3>
                <p className="mb-2">{<LocalizedText value={"We collect technical information such as:"} />}</p>
                <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                  <li>{<LocalizedText value={"IP address;"} />}</li>
                  <li>{<LocalizedText value={"Browser type and version;"} />}</li>
                  <li>{<LocalizedText value={"Operating system;"} />}</li>
                  <li>{<LocalizedText value={"Device type;"} />}</li>
                  <li>{<LocalizedText value={"Device characteristics;"} />}</li>
                  <li>{<LocalizedText value={"Device identifiers;"} />}</li>
                  <li>{<LocalizedText value={"Browser and device signatures;"} />}</li>
                  <li>{<LocalizedText value={"Device fingerprints where legally permitted;"} />}</li>
                  <li>{<LocalizedText value={"Authentication logs;"} />}</li>
                  <li>{<LocalizedText value={"Login and logout information;"} />}</li>
                  <li>{<LocalizedText value={"Date and time of access;"} />}</li>
                  <li>{<LocalizedText value={"Session information;"} />}</li>
                  <li>{<LocalizedText value={"Language preferences;"} />}</li>
                  <li>{<LocalizedText value={"Network information;"} />}</li>
                  <li>{<LocalizedText value={"Error and diagnostic information;"} />}</li>
                  <li>{<LocalizedText value={"Security events;"} />}</li>
                  <li>{<LocalizedText value={"Information relating to suspicious or abnormal activity."} />}</li>
                </ul>
                <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
                  {<LocalizedText value={"\r\n                  We use this information primarily to secure accounts, detect fraud, prevent abuse, investigate suspicious activity, and protect Wayones and its users.\r\n                "} />}</p>
              </div>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 2 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">2.</span> {<LocalizedText value={" How We Collect Personal Data\r\n            "} />}</h2>
            <p>{<LocalizedText value={"We may collect Personal Data from several sources:"} />}</p>
            <div className="space-y-3 pl-2">
              <p><strong>{<LocalizedText value={"Directly From You:"} />}</strong> {<LocalizedText value={" We collect information when you create an account, complete KYC verification, update your profile, initiate or participate in a trade, deposit or withdraw digital assets, communicate with support, submit documents or evidence, participate in a dispute, contact us, or use our Website or Services."} />}</p>
              <p><strong>{<LocalizedText value={"From Service Providers:"} />}</strong> {<LocalizedText value={" We may receive information from third-party providers that assist us with identity verification, fraud detection, security, hosting and infrastructure, data storage, customer support, analytics, payment or transaction-related services, communications, and technical operations."} />}</p>
              <p><strong>{<LocalizedText value={"From Other Users:"} />}</strong> {<LocalizedText value={" We may receive information from other users in connection with P2P trades, trade communications, disputes, payment verification, reports of suspicious activity, or uploaded evidence."} />}</p>
              <p><strong>{<LocalizedText value={"From Blockchain Networks:"} />}</strong> {<LocalizedText value={" When digital assets are transferred through a blockchain network, we may receive publicly available blockchain information, including transaction hashes, wallet addresses, amounts, timestamps, and other information recorded on the relevant network."} />}</p>
              <p><strong>{<LocalizedText value={"From Public or Third-Party Sources:"} />}</strong> {<LocalizedText value={" Where permitted by law, we may obtain information from public sources, compliance databases, fraud-prevention services, identity-verification providers, and other legitimate third-party sources."} />}</p>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 3 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">3.</span> {<LocalizedText value={" How We Use Personal Data\r\n            "} />}</h2>
            <p>{<LocalizedText value={"We may collect, process, use, and retain Personal Data for the following purposes:"} />}</p>
            <div className="space-y-3 pl-2">
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Providing and Operating the Services"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"To create and maintain accounts, authenticate users, process transactions, facilitate P2P trading, operate escrow services, maintain account and ledger records, process deposits and withdrawals, provide customer support, facilitate trade communications, process disputes, and maintain the security and functionality of the Services."} />}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Identity Verification and Compliance"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"To conduct KYC verification, verify identity, prevent fraud, detect suspicious activity, prevent money laundering and other prohibited activity, meet applicable legal, regulatory, and compliance requirements, respond to lawful requests from authorities, and enforce our Terms, policies, and procedures."} />}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Security and Fraud Prevention"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"We use information such as IP addresses, device information, authentication records, transaction history, and account activity to detect unauthorized access, identify suspicious behavior, prevent account takeover, detect fraudulent transactions, prevent abuse of the platform, investigate security incidents, protect users and Wayones, and enforce account-security controls."} />}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Dispute Resolution"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"Personal Data, trade records, communications, payment evidence, transaction information, and documents may be used to investigate and resolve disputes between users. Disputes may be reviewed based on the information and evidence available to Wayones at the time of review."} />}</p>
              </div>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 4 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">4.</span> {<LocalizedText value={" Dispute Resolution and Evidence\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              Wayones may provide dispute-resolution mechanisms for eligible P2P transactions. Where a dispute is opened, users may be required to provide supporting evidence, documents, payment receipts, screenshots, transaction records, communications, or other information within the timeframe specified by Wayones.\r\n            "} />}</p>
            <div className="bg-slate-50 dark:bg-[#151a2d] p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <h3 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Evidence-Based Decisions"} />}</h3>
              <p>{<LocalizedText value={"Dispute outcomes are determined based on the evidence and information available to Wayones, including, where applicable:"} />}</p>
              <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                <li>{<LocalizedText value={"Trade-room communications;"} />}</li>
                <li>{<LocalizedText value={"Payment verification;"} />}</li>
                <li>{<LocalizedText value={"Proof-of-payment documents;"} />}</li>
                <li>{<LocalizedText value={"Blockchain transaction records;"} />}</li>
                <li>{<LocalizedText value={"Account and ledger records;"} />}</li>
                <li>{<LocalizedText value={"Transaction timestamps;"} />}</li>
                <li>{<LocalizedText value={"Information provided by the parties;"} />}</li>
                <li>{<LocalizedText value={"KYC or verification information;"} />}</li>
                <li>{<LocalizedText value={"Other relevant documentation or technical records."} />}</li>
              </ul>
              <p className="pt-2 font-medium text-amber-600 dark:text-amber-400">
                {<LocalizedText value={"\r\n                Users are responsible for providing complete and accurate evidence within the applicable dispute deadline.\r\n              "} />}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {<LocalizedText value={"\r\n                If a user fails to provide requested evidence or documentation within the required timeframe, Wayones may make a determination based on the information available at that time. Wayones does not guarantee that a particular party will receive a favorable dispute outcome and does not act as a court, arbitrator, bank, payment institution, or legal representative of either party merely by providing a platform-based dispute process.\r\n              "} />}</p>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 5 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">5.</span> {<LocalizedText value={" Legal Bases for Processing\r\n            "} />}</h2>
            <p>{<LocalizedText value={"Where applicable law requires a legal basis for processing Personal Data, Wayones may rely on one or more of the following:"} />}</p>
            <ul className="list-disc pl-5 space-y-2 text-slate-600 dark:text-slate-400">
              <li><strong>{<LocalizedText value={"Performance of a contract:"} />}</strong> {<LocalizedText value={" where processing is necessary to provide Services requested by you or perform our agreement with you;"} />}</li>
              <li><strong>{<LocalizedText value={"Legal obligations:"} />}</strong> {<LocalizedText value={" where processing is necessary to comply with applicable laws, regulations, court orders, regulatory requirements, KYC/AML obligations, or lawful requests;"} />}</li>
              <li><strong>{<LocalizedText value={"Legitimate interests:"} />}</strong> {<LocalizedText value={" where processing is necessary for fraud prevention, security, platform integrity, service improvement, dispute resolution, or protection of Wayones and its users;"} />}</li>
              <li><strong>{<LocalizedText value={"Consent:"} />}</strong> {<LocalizedText value={" where we request and obtain your consent for a particular processing activity;"} />}</li>
              <li><strong>{<LocalizedText value={"Protection of rights and safety:"} />}</strong> {<LocalizedText value={" where processing is necessary to protect users, Wayones, or other persons."} />}</li>
            </ul>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {<LocalizedText value={"\r\n              Where we rely on consent, you may withdraw consent where permitted by law. Withdrawal of consent does not affect the lawfulness of processing carried out before withdrawal.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 6 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">6.</span> {<LocalizedText value={" How We Share Personal Data\r\n            "} />}</h2>
            <p className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Wayones does not sell or rent your Personal Data."} />}</p>
            <p>{<LocalizedText value={"We may share Personal Data where reasonably necessary to provide the Services, protect the platform, comply with legal obligations, or perform activities described in this Notice."} />}</p>
            <div className="space-y-3 pl-2">
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Service Providers and Data Processors"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"We may share Personal Data with trusted service providers that process information on our behalf, including providers supporting cloud and database infrastructure, identity verification services, KYC and compliance, security and fraud prevention, secure cloud storage, customer support, communications, and technical operations."} />}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Legal and Regulatory Requests"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"We may disclose information where reasonably necessary to comply with applicable law, respond to lawful government or regulatory requests, comply with court orders or legal processes, investigate suspected fraud or illegal activity, or protect the rights, property, or safety of Wayones, users, or others."} />}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Business Transactions"} />}</h4>
                <p className="text-slate-600 dark:text-slate-400">{<LocalizedText value={"If Wayones is involved in a merger, acquisition, restructuring, financing, sale of assets, bankruptcy, or similar transaction, Personal Data may be transferred as part of that transaction, subject to applicable law."} />}</p>
              </div>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 7 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">7.</span> {<LocalizedText value={" International Transfers\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              Wayones and its service providers may process or store Personal Data in countries other than the country where you reside. Data-protection laws may differ between jurisdictions. Where required by applicable law, we will implement appropriate safeguards for international transfers of Personal Data.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 8 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">8.</span> {<LocalizedText value={" Cookies and Similar Technologies\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              Wayones may use cookies, local storage, device identifiers, and similar technologies to operate and secure the Website and Services (for account authentication, session management, security, fraud prevention, website functionality, preferences, and performance monitoring). You may be able to control cookies through your browser or device settings. Disabling certain cookies may affect the availability or functionality of some Services.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 9 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">9.</span> {<LocalizedText value={" Data Security\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              Wayones implements technical and organizational safeguards designed to protect Personal Data against unauthorized access, alteration, disclosure, misuse, or destruction:\r\n            "} />}</p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
              <li>{<LocalizedText value={"TLS encryption for data transmitted over supported connections;"} />}</li>
              <li>{<LocalizedText value={"Encryption of stored information using industry-standard encryption technologies;"} />}</li>
              <li>{<LocalizedText value={"Access controls and Row-Level Security (RLS);"} />}</li>
              <li>{<LocalizedText value={"Two-factor authentication (TOTP/2FA);"} />}</li>
              <li>{<LocalizedText value={"Restricted access to sensitive systems;"} />}</li>
              <li>{<LocalizedText value={"Security monitoring and authentication logging;"} />}</li>
              <li>{<LocalizedText value={"Fraud and abuse detection;"} />}</li>
              <li>{<LocalizedText value={"Secure infrastructure and storage controls."} />}</li>
            </ul>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {<LocalizedText value={"\r\n              Sensitive authentication secrets, including applicable TOTP/2FA information, are stored using appropriate security controls. You should use a strong, unique password, enable 2FA where available, protect your authentication credentials, and immediately notify Wayones if you suspect unauthorized access to your account.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 10 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">10.</span> {<LocalizedText value={" Data Retention\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              We retain Personal Data for as long as reasonably necessary to provide the Services, maintain account and transaction records, resolve disputes, prevent fraud and abuse, meet legal and regulatory obligations, maintain financial and accounting records, enforce agreements and policies, protect our legitimate interests, or resolve claims or legal proceedings.\r\n            "} />}</p>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {<LocalizedText value={"\r\n              Certain information may be retained after account closure where required by law or reasonably necessary for compliance, fraud prevention, dispute resolution, security, accounting, or legal purposes. Blockchain transactions may be permanently recorded on public blockchain networks and generally cannot be deleted or modified by Wayones.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 11 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">11.</span> {<LocalizedText value={" Your Privacy Rights\r\n            "} />}</h2>
            <p>{<LocalizedText value={"Depending on your jurisdiction and applicable law, you may have rights including:"} />}</p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
              <li>{<LocalizedText value={"The right to request access to Personal Data we hold about you;"} />}</li>
              <li>{<LocalizedText value={"The right to request correction of inaccurate or incomplete information;"} />}</li>
              <li>{<LocalizedText value={"The right to request deletion of certain Personal Data;"} />}</li>
              <li>{<LocalizedText value={"The right to request restriction of certain processing;"} />}</li>
              <li>{<LocalizedText value={"The right to object to certain processing;"} />}</li>
              <li>{<LocalizedText value={"The right to request portability of certain Personal Data;"} />}</li>
              <li>{<LocalizedText value={"The right to withdraw consent where processing is based on consent;"} />}</li>
              <li>{<LocalizedText value={"The right to lodge a complaint with an applicable data-protection authority."} />}</li>
            </ul>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {<LocalizedText value={"\r\n              These rights are not absolute and may be subject to legal, regulatory, security, fraud-prevention, contractual, or other legitimate restrictions (for example, retention of certain transaction and compliance records).\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 12 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">12.</span> {<LocalizedText value={" Children\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              The Services are not intended for individuals under 18 years of age. We do not knowingly permit individuals under 18 to create or maintain accounts or use our Services where such use is prohibited by applicable law. If we learn that Personal Data belonging to an individual under 18 has been collected contrary to applicable requirements, we may take appropriate steps to delete the information and terminate the associated account.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 13 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">13.</span> {<LocalizedText value={" Third-Party Services and Websites\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              The Services may contain links to or integrations with third-party websites, applications, services, wallets, identity-verification providers, payment providers, or other platforms. Wayones is not responsible for the privacy practices of third parties that operate independently from Wayones. We encourage you to review the privacy notices and terms of any third-party service before providing information to them.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 14 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">14.</span> {<LocalizedText value={" Do Not Track\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              Unless otherwise required by applicable law, our Website may not respond to browser-based &ldquo;Do Not Track&rdquo; signals or similar mechanisms.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 15 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">15.</span> {<LocalizedText value={" Marketing and Communications\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              We may send transactional and service-related communications necessary to operate your account (security alerts, login notifications, transaction notifications, trade notifications, dispute notifications, account-related messages, policy updates, and service announcements). Where permitted by law, we may also send marketing communications. You may opt out of promotional communications without affecting essential transactional or security communications.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 16 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">16.</span> {<LocalizedText value={" Accuracy of Information\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              You are responsible for ensuring that information submitted to Wayones is accurate, complete, and up to date. Providing false, misleading, incomplete, or fraudulent information may result in account restrictions, suspension, termination, dispute consequences, or other action permitted under our Terms and applicable law.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 17 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">17.</span> {<LocalizedText value={" Changes to This Privacy Notice\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              We may update this Privacy Notice from time to time to reflect changes in our Services, technology, business practices, legal requirements, regulatory requirements, or industry standards. When we make material changes, we may provide notice through the Website, email, account notifications, or another appropriate method.\r\n            "} />}</p>
            <p>
              {<LocalizedText value={"\r\n              The &ldquo;Last Updated&rdquo; date at the beginning of this Notice indicates when the Notice was most recently revised. Your continued use of the Services after an updated Privacy Notice becomes effective constitutes acknowledgment of the updated Notice, to the extent permitted by applicable law.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 18 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">18.</span> {<LocalizedText value={"Contact Us"} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              If you have questions about this Privacy Notice or wish to exercise an applicable privacy right, please contact Wayones through the official support channels made available through the Website or your Wayones account:\r\n            "} />}</p>
            <div className="p-4 bg-slate-50 dark:bg-[#151a2d] rounded-xl border border-slate-200 dark:border-slate-800">
              <p className="font-semibold text-slate-900 dark:text-white">{<LocalizedText value={"Wayones Support &amp; Compliance Desk"} />}</p>
              <p className="text-slate-600 dark:text-slate-400 mt-1">
                {<LocalizedText value={"\r\n                Email:"} />}{' '}
                <a href="mailto:support@wayones.com" className="text-amber-600 dark:text-amber-400 underline font-mono">
                  {<LocalizedText value={"\r\n                  support@wayones.com\r\n                "} />}</a>
              </p>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {<LocalizedText value={"\r\n              When submitting a privacy request, we may request sufficient information to verify your identity and protect your account and Personal Data from unauthorized disclosure. Information collected solely to verify a privacy request will be used for verification and related security purposes.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 19 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">19.</span> {<LocalizedText value={" Data Controller\r\n            "} />}</h2>
            <p>
              {<LocalizedText value={"\r\n              For purposes of applicable data-protection laws, the entity responsible for determining the purposes and means of processing your Personal Data may act as the relevant "} />}<strong>{<LocalizedText value={"data controller"} />}</strong>{<LocalizedText value={". Where required by applicable law, additional information regarding the identity and contact details of the relevant data controller may be provided through the applicable Wayones Services or upon request.\r\n            "} />}</p>
          </section>

          <hr className="border-slate-200 dark:border-[#1e2640]" />

          {/* Section 20 */}
          <section className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="text-amber-500 font-mono">20.</span> {<LocalizedText value={" Important Privacy and Platform Notice\r\n            "} />}</h2>
            <div className="p-5 bg-amber-500/5 border border-amber-500/20 rounded-xl space-y-3">
              <p className="font-semibold text-slate-900 dark:text-white">
                {<LocalizedText value={"\r\n                Wayones collects and processes Personal Data primarily to provide a secure P2P trading, escrow, transaction, identity-verification, and dispute-resolution environment.\r\n              "} />}</p>
              <p className="text-slate-600 dark:text-slate-400 text-xs leading-relaxed">
                {<LocalizedText value={"\r\n                Wayones does not sell, rent, or monetize Personal Data as a commercial data product. However, information may be disclosed or processed where reasonably necessary to operate the Services, comply with legal and regulatory obligations, prevent fraud and abuse, protect users and the platform, resolve disputes, enforce our agreements, or use authorized service providers.\r\n              "} />}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {<LocalizedText value={"\r\n                Nothing in this Privacy Notice is intended to exclude, restrict, or waive any right, remedy, liability, or obligation that cannot lawfully be excluded or restricted under applicable law.\r\n              "} />}</p>
            </div>
          </section>

          {/* Bottom Back to Home / Terms Link */}
          <div className="border-t border-slate-200 dark:border-[#1e2640] pt-6 flex flex-wrap justify-between items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
            <Link href="/" className="hover:text-amber-600 dark:hover:text-amber-400 underline">
              {<LocalizedText value={"\r\n              &larr; Back to Home\r\n            "} />}</Link>
            <div className="flex gap-4">
              <Link href="/terms" className="hover:text-amber-600 dark:hover:text-amber-400 underline">
                {<LocalizedText value={"Terms of Service"} />}</Link>
              <a href="mailto:support@wayones.com" className="hover:text-amber-600 dark:hover:text-amber-400 underline">
                {<LocalizedText value={"\r\n                Contact Privacy Desk\r\n              "} />}</a>
            </div>
          </div>

        </div>
      </main>
      <Footer />
    </div>
  );
}

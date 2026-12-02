import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { LegalDocumentBanner, LegalRiskWarningTitle } from '@/components/legal/legal-document-banner';
import { LocalizedText } from '@/components/i18n/localized-text';

export const metadata = {
  title: "Terms of Service",
  description: "Official Wayones™ Peer-to-Peer Digital Asset Marketplace Terms of Service.",
};

export default function TermsPage() {
  return (
    <div className="flex flex-col min-h-screen bg-slate-50 dark:bg-[#07090e] text-slate-900 dark:text-slate-100 transition-colors">
      <Header />
      <main className="flex-grow container mx-auto px-4 py-12 md:py-16 max-w-4xl">
        <div className="legal-document-content min-w-0 w-full bg-white dark:bg-[#0f1423] border border-slate-200 dark:border-[#1e2640] rounded-2xl p-6 sm:p-10 md:p-12 shadow-sm">
          
          <LegalDocumentBanner
            document="terms"
            effectiveDate="January 1, 2026"
            lastUpdated="September 9, 2026"
          />

          {/* High-Risk Warning Box */}
          <div className="bg-amber-500/10 border border-amber-500/20 text-amber-900 dark:text-amber-200 rounded-xl p-5 mb-10 text-sm leading-relaxed">
            <h2 className="text-base font-bold mb-2 flex items-center gap-2 text-amber-800 dark:text-amber-300">
              <LegalRiskWarningTitle />
            </h2>
            <p className="mb-3">
              {<LocalizedText value={"\r\n              PLEASE READ THESE TERMS OF SERVICE CAREFULLY BEFORE CREATING AN ACCOUNT OR USING Wayones™.\r\n            "} />}</p>
            <p className="mb-3">
              {<LocalizedText value={"\r\n              These Terms of Service (&ldquo;Terms,&rdquo; &ldquo;Agreement,&rdquo; or &ldquo;Terms of Service&rdquo;) govern your access to and use of the Wayones platform, website, mobile applications, digital asset wallet services, peer-to-peer marketplace, escrow services, internal transfers, and related services.\r\n            "} />}</p>
            <p className="mb-3">
              {<LocalizedText value={"\r\n              By creating an account, accessing the platform, browsing the marketplace, posting an offer, accepting an offer, initiating a trade, depositing, withdrawing, transferring, or otherwise using any Wayones service, you acknowledge that you have read, understood, and agreed to be bound by these Terms.\r\n            "} />}</p>
            <p className="mb-3">
              {<LocalizedText value={"\r\n              If you do not agree with these Terms, you must not create an account or use Wayones.\r\n            "} />}</p>
            <p className="font-bold uppercase tracking-wide">
              {<LocalizedText value={"\r\n              DIGITAL ASSETS ARE HIGH-RISK PRODUCTS. THEIR VALUE MAY CHANGE RAPIDLY AND YOU MAY LOSE SOME OR ALL OF THE VALUE OF DIGITAL ASSETS YOU BUY, SELL, HOLD, OR TRANSFER. YOU ARE SOLELY RESPONSIBLE FOR EVALUATING WHETHER USE OF Wayones IS APPROPRIATE FOR YOU.\r\n            "} />}</p>
          </div>

          {/* Full 67 Sections */}
          <div className="space-y-8 text-sm text-slate-700 dark:text-slate-300 leading-relaxed divide-y divide-slate-100 dark:divide-[#1a2238]">
            
            <section className="pt-6 first:pt-0">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"1. ABOUT Wayones AND ITS SERVICES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones™ (&ldquo;Wayones,&rdquo; &ldquo;we,&rdquo; &ldquo;us,&rdquo; or &ldquo;our&rdquo;) operates a peer-to-peer digital asset marketplace designed to allow users to buy and sell supported digital assets directly with one another."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Wayones may provide the following services:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Peer-to-peer digital asset trading;"} />}</li>
                <li>{<LocalizedText value={"Marketplace advertisements and offers;"} />}</li>
                <li>{<LocalizedText value={"Digital asset wallets;"} />}</li>
                <li>{<LocalizedText value={"Escrow locking and release services;"} />}</li>
                <li>{<LocalizedText value={"Internal user-to-user transfers;"} />}</li>
                <li>{<LocalizedText value={"External digital asset deposits and withdrawals;"} />}</li>
                <li>{<LocalizedText value={"Transaction chat and communication tools;"} />}</li>
                <li>{<LocalizedText value={"Trade dispute and review services;"} />}</li>
                <li>{<LocalizedText value={"Account security and authentication features;"} />}</li>
                <li>{<LocalizedText value={"Transaction history and account records; and"} />}</li>
                <li>{<LocalizedText value={"Other features that Wayones may introduce from time to time."} />}</li>
              </ol>
              <p className="mb-2">{<LocalizedText value={"Wayones provides the technology and infrastructure through which users can interact with one another."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Unless expressly stated otherwise, Wayones is not the buyer or seller in a peer-to-peer transaction. A transaction is entered into between the users participating in that transaction."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Wayones may temporarily hold or lock digital assets as part of its escrow and transaction procedures. Such locking is intended to facilitate the completion of a P2P transaction and does not change the user&apos;s responsibility for complying with these Terms."} />}</p>
              <p>{<LocalizedText value={"Wayones does not guarantee that any particular offer, buyer, seller, payment method, price, transaction, or trading opportunity will always be available."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"2. ACCEPTANCE OF THESE TERMS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"By using Wayones, you confirm that:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"You have read and understood these Terms;"} />}</li>
                <li>{<LocalizedText value={"You agree to comply with these Terms;"} />}</li>
                <li>{<LocalizedText value={"You will provide truthful and accurate information;"} />}</li>
                <li>{<LocalizedText value={"You will use Wayones only for legitimate purposes;"} />}</li>
                <li>{<LocalizedText value={"You will not attempt to circumvent Wayones controls;"} />}</li>
                <li>{<LocalizedText value={"You will maintain the security of your account;"} />}</li>
                <li>{<LocalizedText value={"You accept the risks associated with digital assets and peer-to-peer transactions; and"} />}</li>
                <li>{<LocalizedText value={"You accept that Wayones may take actions necessary to protect the platform, its users, and its operations."} />}</li>
              </ol>
              <p>{<LocalizedText value={"If you do not agree to these requirements, you must stop using Wayones."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"3. ELIGIBILITY"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"You must be at least 18 years old and have sufficient legal capacity to create and operate a Wayones account."} />}</p>
              <p className="mb-2">{<LocalizedText value={"By registering, you represent and confirm that:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"You are at least 18 years old;"} />}</li>
                <li>{<LocalizedText value={"The information you provide is accurate;"} />}</li>
                <li>{<LocalizedText value={"You are creating the account for yourself or for an entity you are authorized to represent;"} />}</li>
                <li>{<LocalizedText value={"You are not attempting to create an account using another person&apos;s identity;"} />}</li>
                <li>{<LocalizedText value={"You have not previously been permanently banned from Wayones unless Wayones has expressly authorized you to return;"} />}</li>
                <li>{<LocalizedText value={"You will not allow another person to operate your account; and"} />}</li>
                <li>{<LocalizedText value={"You will comply with all applicable requirements relevant to your use of the platform."} />}</li>
              </ol>
              <p>{<LocalizedText value={"Wayones may refuse registration or restrict access where necessary for security, compliance, fraud prevention, risk management, or protection of the platform."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"4. ACCOUNT REGISTRATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"To access certain Wayones services, you must create an account."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You agree to provide accurate, complete, and current information during registration and whenever Wayones requests updated information."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You must not:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Create an account using false information;"} />}</li>
                <li>{<LocalizedText value={"Use another person&apos;s identity;"} />}</li>
                <li>{<LocalizedText value={"Impersonate another person;"} />}</li>
                <li>{<LocalizedText value={"Provide misleading information;"} />}</li>
                <li>{<LocalizedText value={"Manipulate your country or location information;"} />}</li>
                <li>{<LocalizedText value={"Create an account for another person without authorization;"} />}</li>
                <li>{<LocalizedText value={"Create multiple personal accounts;"} />}</li>
                <li>{<LocalizedText value={"Sell, rent, lease, lend, or transfer your account;"} />}</li>
                <li>{<LocalizedText value={"Allow another person to access or operate your account; or"} />}</li>
                <li>{<LocalizedText value={"Use an account that belongs to another person."} />}</li>
              </ul>
              <p>{<LocalizedText value={"Wayones may require additional information or verification before allowing access to certain services, limits, transactions, withdrawals, or features."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"5. ONE ACCOUNT PER PERSON"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Each individual may maintain only one active personal Wayones account unless Wayones expressly permits otherwise."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Creating multiple accounts to circumvent:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Trading limits;"} />}</li>
                <li>{<LocalizedText value={"Withdrawal limits;"} />}</li>
                <li>{<LocalizedText value={"Security controls;"} />}</li>
                <li>{<LocalizedText value={"Restrictions;"} />}</li>
                <li>{<LocalizedText value={"Suspensions;"} />}</li>
                <li>{<LocalizedText value={"Fees;"} />}</li>
                <li>{<LocalizedText value={"Reputation systems;"} />}</li>
                <li>{<LocalizedText value={"Verification requirements; or"} />}</li>
                <li>{<LocalizedText value={"Other Wayones controls"} />}</li>
              </ul>
              <p className="mb-2">{<LocalizedText value={"is strictly prohibited."} />}</p>
              <p>{<LocalizedText value={"Wayones may link accounts that appear to be controlled by the same person or group and may restrict, suspend, or terminate such accounts."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"6. IDENTITY VERIFICATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones may require users to complete identity verification before or during the use of certain services."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Verification may require information such as:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Full legal name;"} />}</li>
                <li>{<LocalizedText value={"Date of birth;"} />}</li>
                <li>{<LocalizedText value={"Country of residence or origin;"} />}</li>
                <li>{<LocalizedText value={"Address;"} />}</li>
                <li>{<LocalizedText value={"Identification information;"} />}</li>
                <li>{<LocalizedText value={"Identification documents;"} />}</li>
                <li>{<LocalizedText value={"Photographs;"} />}</li>
                <li>{<LocalizedText value={"Biometric information;"} />}</li>
                <li>{<LocalizedText value={"Contact information; or"} />}</li>
                <li>{<LocalizedText value={"Other information reasonably necessary for account verification and security."} />}</li>
              </ul>
              <p className="mb-2">{<LocalizedText value={"You agree that all information and documents submitted for verification must be authentic, accurate, current, and belong to you."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Submitting altered, fabricated, stolen, borrowed, or misleading identity information is strictly prohibited."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Once certain identity information has been verified, Wayones may lock or restrict modification of that information to prevent identity abuse, account sharing, impersonation, and fraud."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Wayones may request additional verification at any time."} />}</p>
              <p>{<LocalizedText value={"Failure to complete required verification may result in restricted trading, withdrawals, transfers, or other account functions."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"7. ACCOUNT SECURITY"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"You are responsible for protecting your Wayones account. You must keep secure:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Passwords;"} />}</li>
                <li>{<LocalizedText value={"Authentication codes;"} />}</li>
                <li>{<LocalizedText value={"Two-factor authentication credentials;"} />}</li>
                <li>{<LocalizedText value={"Backup codes;"} />}</li>
                <li>{<LocalizedText value={"Recovery information;"} />}</li>
                <li>{<LocalizedText value={"API credentials, where applicable;"} />}</li>
                <li>{<LocalizedText value={"Devices used to access your account; and"} />}</li>
                <li>{<LocalizedText value={"Any other account credentials."} />}</li>
              </ul>
              <p className="mb-2">{<LocalizedText value={"You must immediately notify Wayones if you believe:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Your password has been compromised;"} />}</li>
                <li>{<LocalizedText value={"Someone has accessed your account without permission;"} />}</li>
                <li>{<LocalizedText value={"Your authentication credentials have been exposed;"} />}</li>
                <li>{<LocalizedText value={"Your device has been compromised; or"} />}</li>
                <li>{<LocalizedText value={"Unauthorized activity has occurred."} />}</li>
              </ol>
              <p className="mb-2">{<LocalizedText value={"You must never share your password, authentication codes, backup codes, or recovery credentials with another person."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Wayones will not ask you to disclose your password or authentication codes through unofficial communication channels."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You should never provide remote access to your device while logged into your Wayones account."} />}</p>
              <p>{<LocalizedText value={"Wayones is not responsible for losses caused by your failure to adequately secure your account, except where such responsibility cannot be excluded under these Terms."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"8. DIGITAL ASSET WALLET"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones may provide digital asset wallet functionality that allows you to deposit, hold, transfer, and withdraw supported digital assets."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Your wallet balance displayed on Wayones represents the balance associated with your account within the Wayones system."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Supported assets, networks, deposit methods, withdrawal methods, limits, confirmations, and availability may change at any time."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You are solely responsible for providing accurate transaction information."} />}</p>
              <p className="mb-2">{<LocalizedText value={"If you provide an incorrect wallet address, network, asset, amount, memo, tag, or other transaction information, Wayones may be unable to recover the assets."} />}</p>
              <p>{<LocalizedText value={"Wayones is not responsible for losses caused by incorrect transaction information supplied by you."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"9. DIGITAL ASSET DEPOSITS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"When depositing digital assets to Wayones, you must:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Select the correct asset;"} />}</li>
                <li>{<LocalizedText value={"Select the correct network;"} />}</li>
                <li>{<LocalizedText value={"Use the correct deposit address;"} />}</li>
                <li>{<LocalizedText value={"Include any required memo or destination information; and"} />}</li>
                <li>{<LocalizedText value={"Send only supported assets and networks."} />}</li>
              </ol>
              <p className="mb-2">{<LocalizedText value={"Sending an unsupported asset or sending an asset through an unsupported network may result in permanent loss."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Blockchain transactions may require network confirmations before becoming available in your Wayones balance."} />}</p>
              <p>{<LocalizedText value={"Wayones does not guarantee a specific confirmation time."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"10. DIGITAL ASSET WITHDRAWALS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Withdrawals are subject to applicable Wayones security controls. Wayones may require:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Two-factor authentication;"} />}</li>
                <li>{<LocalizedText value={"Additional verification;"} />}</li>
                <li>{<LocalizedText value={"Withdrawal confirmation;"} />}</li>
                <li>{<LocalizedText value={"Security review;"} />}</li>
                <li>{<LocalizedText value={"Temporary withdrawal restrictions; or"} />}</li>
                <li>{<LocalizedText value={"Other protective measures."} />}</li>
              </ul>
              <p className="mb-2">{<LocalizedText value={"Once a blockchain transaction has been submitted and confirmed for processing, it may not be possible to cancel or reverse it."} />}</p>
              <p>{<LocalizedText value={"You are responsible for checking the asset, network, wallet address, amount, memo or tag, and other transaction details before confirming a withdrawal."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"11. PEER-TO-PEER MARKETPLACE"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones provides a marketplace where users may create offers to buy or sell supported digital assets."} />}</p>
              <p className="mb-2">{<LocalizedText value={"An offer may contain:"} />}</p>
              <ul className="list-disc list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Digital asset;"} />}</li>
                <li>{<LocalizedText value={"Price;"} />}</li>
                <li>{<LocalizedText value={"Amount;"} />}</li>
                <li>{<LocalizedText value={"Minimum and maximum transaction limits;"} />}</li>
                <li>{<LocalizedText value={"Payment method;"} />}</li>
                <li>{<LocalizedText value={"Payment instructions;"} />}</li>
                <li>{<LocalizedText value={"Payment window;"} />}</li>
                <li>{<LocalizedText value={"Additional trade requirements; and"} />}</li>
                <li>{<LocalizedText value={"Other conditions permitted by Wayones."} />}</li>
              </ul>
              <p className="mb-2">{<LocalizedText value={"The creator of an offer is responsible for ensuring that the offer information is accurate and complies with these Terms."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Users must carefully review an offer before accepting it."} />}</p>
              <p>{<LocalizedText value={"Once a trade is initiated, the parties are expected to follow the terms displayed in the trade room."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"12. P2P ESCROW"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"When a seller initiates a qualifying P2P transaction, the relevant digital assets may be automatically locked in Wayones escrow."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Locked assets cannot normally be withdrawn or used for another transaction while the trade remains active."} />}</p>
              <p className="mb-2">{<LocalizedText value={"The purpose of escrow is to help ensure that the digital assets remain available while the buyer completes the required payment."} />}</p>
              <p>{<LocalizedText value={"Escrow does not guarantee that a fiat payment will be completed, received, cleared, or irreversible."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"13. BUYER RESPONSIBILITIES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"A buyer must:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Read the seller&apos;s offer carefully;"} />}</li>
                <li>{<LocalizedText value={"Follow the seller&apos;s stated payment instructions;"} />}</li>
                <li>{<LocalizedText value={"Pay the exact required amount;"} />}</li>
                <li>{<LocalizedText value={"Use an approved payment method;"} />}</li>
                <li>{<LocalizedText value={"Use a payment account belonging to the buyer;"} />}</li>
                <li>{<LocalizedText value={"Complete payment within the specified payment period;"} />}</li>
                <li>{<LocalizedText value={"Mark the trade as paid only after actually making payment;"} />}</li>
                <li>{<LocalizedText value={"Upload genuine payment evidence when requested;"} />}</li>
                <li>{<LocalizedText value={"Remain available in the trade room; and"} />}</li>
                <li>{<LocalizedText value={"Cooperate with any dispute review."} />}</li>
              </ol>
              <p>{<LocalizedText value={"A buyer must not falsely mark a trade as paid, submit fabricated evidence, intentionally delay a trade, or pressure a seller into releasing assets before payment is verified."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"14. SELLER RESPONSIBILITIES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"A seller must:"} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 mb-3">
                <li>{<LocalizedText value={"Maintain sufficient digital assets to support active offers;"} />}</li>
                <li>{<LocalizedText value={"Provide accurate offer instructions;"} />}</li>
                <li>{<LocalizedText value={"Monitor active trades;"} />}</li>
                <li>{<LocalizedText value={"Verify incoming payments carefully;"} />}</li>
                <li>{<LocalizedText value={"Confirm that the payment has actually been received;"} />}</li>
                <li>{<LocalizedText value={"Confirm that the payment satisfies the offer requirements;"} />}</li>
                <li>{<LocalizedText value={"Release escrow promptly after valid payment is confirmed;"} />}</li>
                <li>{<LocalizedText value={"Respond to trade-related messages;"} />}</li>
                <li>{<LocalizedText value={"Cooperate with dispute investigations; and"} />}</li>
                <li>{<LocalizedText value={"Keep inactive offers disabled."} />}</li>
              </ol>
              <p>{<LocalizedText value={"A seller must not falsely claim that payment was not received when valid payment has been received, or refuse to release escrow after verified receipt."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"15. PAYMENT VERIFICATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Unless an offer expressly specifies custom payment settlement instructions, payments should be confirmed and received as agreed in the trade terms."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You must ensure that all funds transferred originate from authorized accounts, that transaction details match the agreed specifications, and that no stolen payment instruments or fraudulent chargebacks are utilized."} />}</p>
              <p>{<LocalizedText value={"A transaction may be subject to dispute review or cancelled if payment settlement cannot be verified by the recipient."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"16. ON-PLATFORM COMMUNICATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"All trade-related communication must remain inside the official Wayones trade room unless Wayones expressly permits otherwise."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Users must not attempt to move a trade outside Wayones through external messaging apps, social media, email, or private channels."} />}</p>
              <p>{<LocalizedText value={"Wayones may review trade-room communications when necessary for security, fraud prevention, support, dispute resolution, or enforcement."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"17. OFF-PLATFORM TRADING"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Users must not use Wayones to arrange transactions that are ultimately completed outside Wayones."} />}</p>
              <p className="mb-2">{<LocalizedText value={"You must not exchange external contact details for off-platform trades, direct users to other platforms, offer discounts for off-platform completion, or encourage trade cancellations."} />}</p>
              <p>{<LocalizedText value={"Wayones may restrict or terminate accounts involved in off-platform trading."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"18. PAYMENT VERIFICATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Users are responsible for verifying payments. A payment screenshot, receipt, notification, or other evidence does not automatically establish that funds have been received."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Sellers should verify their actual bank or payment account before releasing escrow."} />}</p>
              <p>{<LocalizedText value={"Users must not provide fabricated, altered, edited, misleading, or incomplete payment evidence."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"19. TRADE TIMERS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones may impose time limits for buyers to complete payment and for sellers to respond or release assets."} />}</p>
              <p className="mb-2">{<LocalizedText value={"Users must not intentionally manipulate, abuse, or stall trade timers (such as opening trades without payment intent, repeatedly marking paid without paying, or delaying release)."} />}</p>
              <p>{<LocalizedText value={"Such activity is considered market abuse and subject to account restriction."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"20. TRADE CANCELLATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"A trade may be cancelled when payment is not made in time, instructions are not followed, parties mutually agree, or platform risk reviews dictate cancellation."} />}</p>
              <p>{<LocalizedText value={"Repeated unnecessary cancellations may negatively affect account reputation or trading privileges."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"21. DISPUTES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Either party may initiate a dispute when a trade cannot be resolved between buyer and seller."} />}</p>
              <p className="mb-2">{<LocalizedText value={"When a dispute is opened, Wayones may restrict escrow movement, review trade messages and logs, request payment proof/documents, and make an authoritative determination based on available evidence."} />}</p>
              <p>{<LocalizedText value={"Users must cooperate fully with dispute investigations."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"22. DISPUTE EVIDENCE"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Evidence submitted must be genuine, unaltered, and complete (including bank statements, video recordings, blockchain txids, and unedited receipts)."} />}</p>
              <p>{<LocalizedText value={"A user who refuses or fails to provide requested evidence may have the dispute resolved against them."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"23. DISPUTE DECISIONS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones may resolve a dispute in favor of the buyer where valid payment was received by the seller, or in favor of the seller where valid payment was not received, was reversed, or violated offer conditions."} />}</p>
              <p>{<LocalizedText value={"Where evidence is ambiguous, Wayones may determine an equitable resolution based on the full transaction history."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"24. DISPUTE APPEALS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Users may request review of a dispute decision through Wayones Support by presenting new, substantial evidence."} />}</p>
              <p>{<LocalizedText value={"Final internal dispute decisions may be treated as conclusive for platform purposes."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"25. CHARGEBACKS AND PAYMENT REVERSALS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Users must not intentionally reverse, dispute, charge back, or cancel payment after receiving digital assets."} />}</p>
              <p>{<LocalizedText value={"In the event of a chargeback, Wayones may freeze balances, restrict withdrawals, recover funds, or terminate offending accounts."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"26. INTERNAL TRANSFERS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones allows instant internal transfers between Wayones user balances. Users are responsible for confirming recipient usernames and amounts."} />}</p>
              <p>{<LocalizedText value={"Internal transfers are irreversible once executed on the ledger."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"27. FEES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Unless otherwise stated, the standard Wayones P2P escrow fee is "} />}<strong>{<LocalizedText value={"1.5% of the gross trade value upon successful settlement"} />}</strong>.</p>
              <p className="mb-2">{<LocalizedText value={"The standard internal user-to-user transfer fee is "} />}<strong>1.5%</strong>.</p>
              <p>{<LocalizedText value={"Applicable network withdrawal fees and platform charges are displayed transparently prior to confirmation."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"28. NO REFUNDS OF COMPLETED SERVICES"} />}</h2>
              <p>{<LocalizedText value={"Once a blockchain transaction has been broadcast or a trade settled, associated platform fees are non-refundable."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"29. MARKETPLACE OFFERS"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Offer creators must ensure prices, limits, payment terms, and trade requirements are accurate and lawful."} />}</p>
              <p>{<LocalizedText value={"Wayones reserves the right to remove or modify offers violating platform standards."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"30. USER REPUTATION"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"Wayones maintains feedback scores, completion metrics, and trade statistics."} />}</p>
              <p>{<LocalizedText value={"Manipulating reputation (via fake reviews, self-trading, extortion, or multi-accounting) is strictly prohibited."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"31. PROHIBITED ACTIVITIES"} />}</h2>
              <p className="mb-2">{<LocalizedText value={"You must not use Wayones for fraud, theft, money laundering, darknet transactions, malware dissemination, scrapers, harassment, extortion, impersonation, or unauthorized access attempts."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"32. MARKET MANIPULATION"} />}</h2>
              <p>{<LocalizedText value={"Wash trading, deceptive order book manipulation, artificial volume inflation, and coordinated disruption of counterparties are strictly prohibited."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"33. FRAUD AND DECEPTIVE ACTIVITY"} />}</h2>
              <p>{<LocalizedText value={"Wayones maintains a zero-tolerance policy against deceptive conduct, fake receipts, stolen accounts, phishing, and social engineering."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"34. ACCOUNT SUSPENSION AND RESTRICTION"} />}</h2>
              <p>{<LocalizedText value={"Wayones may restrict trading, withdrawals, or account access during active security reviews, risk alerts, or compliance inquiries."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"35. ACCOUNT TERMINATION"} />}</h2>
              <p>{<LocalizedText value={"Wayones may permanently terminate accounts involved in material breaches of these Terms or fraudulent activity."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"36. RESTRICTED ACCESS AND BALANCES"} />}</h2>
              <p>{<LocalizedText value={"Balances subject to unresolved disputes or security investigations may remain frozen until the investigation completes."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"37. BLOCKCHAIN RISKS"} />}</h2>
              <p>{<LocalizedText value={"Wayones does not control decentralized blockchain networks and is not liable for forks, reorgs, protocol disruptions, or high on-chain network congestion fees."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"38. PRICING AND TECHNICAL ERRORS"} />}</h2>
              <p>{<LocalizedText value={"In the event of typographical or computational pricing errors on the platform, Wayones may take corrective actions to restore ledger integrity."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"39. SERVICE AVAILABILITY"} />}</h2>
              <p>{<LocalizedText value={"Platform services are provided subject to routine maintenance, upgrades, and operational availability."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"40. LIMITS"} />}</h2>
              <p>{<LocalizedText value={"Wayones may establish tier-based limits for deposits, withdrawals, internal transfers, and active trade volumes."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"41. TAX RESPONSIBILITY"} />}</h2>
              <p>{<LocalizedText value={"Users are solely responsible for determining, calculating, and remitting any taxes arising from their cryptocurrency transactions."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"42. NO INVESTMENT OR FINANCIAL ADVICE"} />}</h2>
              <p>{<LocalizedText value={"Wayones does not provide financial, investment, legal, or tax advice. All trading decisions are made independently by the user."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"43. DIGITAL ASSET RISK"} />}</h2>
              <p>{<LocalizedText value={"You acknowledge price volatility, liquidity hazards, private key losses, and the irreversible nature of cryptocurrency transactions."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"44. USER CONTENT"} />}</h2>
              <p>{<LocalizedText value={"You retain ownership of content submitted to the platform but grant Wayones the license to host and process such data for service operations."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"45. MONITORING AND SECURITY"} />}</h2>
              <p>{<LocalizedText value={"Wayones utilizes automated systems and risk analysts to monitor platform activities, prevent fraudulent behavior, and protect user assets."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"46. PRIVACY"} />}</h2>
              <p>{<LocalizedText value={"Personal information is processed in strict compliance with the Wayones Privacy Policy for account verification, transaction processing, and security."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"47. COMMUNICATIONS"} />}</h2>
              <p>{<LocalizedText value={"Official notices are communicated via platform in-app alerts, trade-room logs, and registered account email addresses."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"48. INTELLECTUAL PROPERTY"} />}</h2>
              <p>{<LocalizedText value={"Wayones trademarks, interface designs, logos, software, and proprietary code are protected intellectual property of Wayones."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"49. THIRD-PARTY SERVICES AND CONTENT"} />}</h2>
              <p>{<LocalizedText value={"Wayones is not responsible for the independent performance or uptime of external payment processors, banking rails, or third-party identity providers."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"50. USER DISPUTES"} />}</h2>
              <p>{<LocalizedText value={"Disputes between users must be addressed through the Wayones trade-room dispute workflow."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"51. RELEASE"} />}</h2>
              <p>{<LocalizedText value={"To the maximum extent permitted by law, users release Wayones and its affiliates from claims arising directly between users."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"52. INDEMNIFICATION"} />}</h2>
              <p>{<LocalizedText value={"You agree to indemnify and hold harmless Wayones from third-party claims, liabilities, or losses resulting from your breach of these Terms."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"53. LIMITATION OF LIABILITY"} />}</h2>
              <p>{<LocalizedText value={"Wayones liability for claims arising out of service use shall not exceed total platform fees paid by you in the preceding 12 months."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"54. NO WARRANTY"} />}</h2>
              <p>{<LocalizedText value={"Wayones services are provided &ldquo;AS IS&rdquo; and &ldquo;AS AVAILABLE&rdquo; without warranties of uninterrupted uptime or error-free operation."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"55. FORCE MAJEURE"} />}</h2>
              <p>{<LocalizedText value={"Wayones is not liable for performance failures resulting from major network disruptions, acts of civil authority, power outages, or natural disasters."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"56. CHANGES TO THE SERVICES"} />}</h2>
              <p>{<LocalizedText value={"Wayones reserves the right to modify features, trading pairs, network parameters, and fee schedules."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"57. CHANGES TO THESE TERMS"} />}</h2>
              <p>{<LocalizedText value={"Updated terms become effective immediately upon posting to the platform. Continued use indicates agreement to revised Terms."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"58. NO WAIVER"} />}</h2>
              <p>{<LocalizedText value={"Failure by Wayones to strictly enforce any provision does not constitute a waiver of future enforcement rights."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"59. SEVERABILITY"} />}</h2>
              <p>{<LocalizedText value={"If any clause is deemed invalid or unenforceable, the remaining clauses remain fully enforceable."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"60. ENTIRE AGREEMENT"} />}</h2>
              <p>{<LocalizedText value={"These Terms comprise the entire understanding between you and Wayones regarding marketplace usage."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"61. ASSIGNMENT"} />}</h2>
              <p>{<LocalizedText value={"Users may not assign accounts without prior written consent from Wayones."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"62. SURVIVAL"} />}</h2>
              <p>{<LocalizedText value={"Provisions concerning dispute resolution, liability, indemnification, and fees survive account closure."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"63. RECORDS"} />}</h2>
              <p>{<LocalizedText value={"Wayones maintains secure audit logs of trading and blockchain operations for compliance and security."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"64. SUPPORT"} />}</h2>
              <p>{<LocalizedText value={"Official user support is available through verified in-app tickets and support channels."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"65. USER RESPONSIBILITY"} />}</h2>
              <p>{<LocalizedText value={"You remain solely responsible for reviewing counterpart terms, wallet addresses, credentials, and trade conditions."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"66. ACKNOWLEDGEMENT OF P2P RISKS"} />}</h2>
              <p>{<LocalizedText value={"You acknowledge that P2P trading involves direct buyer-seller interactions and accept counterparty and payment method risks."} />}</p>
            </section>

            <section className="pt-6">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">{<LocalizedText value={"67. FINAL ACKNOWLEDGEMENT"} />}</h2>
              <p className="font-semibold text-slate-900 dark:text-white mb-2">
                {<LocalizedText value={"\r\n                BY CREATING A Wayones ACCOUNT OR USING ANY Wayones SERVICE, YOU CONFIRM THAT:\r\n              "} />}</p>
              <ol className="list-decimal list-inside space-y-1 pl-2 font-medium">
                <li>{<LocalizedText value={"YOU HAVE READ THESE TERMS;"} />}</li>
                <li>{<LocalizedText value={"YOU UNDERSTAND THESE TERMS;"} />}</li>
                <li>{<LocalizedText value={"YOU AGREE TO FOLLOW THESE TERMS;"} />}</li>
                <li>{<LocalizedText value={"YOU UNDERSTAND THE RISKS OF DIGITAL ASSETS;"} />}</li>
                <li>{<LocalizedText value={"YOU ACCEPT RESPONSIBILITY FOR YOUR ACCOUNT;"} />}</li>
                <li>{<LocalizedText value={"YOU ACCEPT RESPONSIBILITY FOR YOUR TRANSACTIONS;"} />}</li>
                <li>{<LocalizedText value={"YOU WILL NOT USE Wayones FOR FRAUDULENT OR PROHIBITED ACTIVITY; AND"} />}</li>
                <li>{<LocalizedText value={"YOU AGREE THAT Wayones MAY TAKE REASONABLE ACTIONS TO PROTECT ITS PLATFORM, USERS, AND SERVICES."} />}</li>
              </ol>
            </section>

          </div>

          {/* Footer Sign-off */}
          <div className="border-t border-slate-200 dark:border-[#1e2640] pt-8 mt-12 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
            <div>
              <strong>{<LocalizedText value={"Wayones™"} />}</strong> {<LocalizedText value={" &bull; All Rights Reserved.\r\n            "} />}</div>
            <div>
              {<LocalizedText value={"\r\n              Effective Date: January 1, 2026 &bull; Last Updated: September 9, 2026\r\n            "} />}</div>
          </div>

        </div>
      </main>
      <Footer />
    </div>
  );
}

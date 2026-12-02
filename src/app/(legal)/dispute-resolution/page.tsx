
import Link from "next/link";
import { Gavel, MessageSquare, ShieldCheck } from "lucide-react";
import { LocalizedText } from '@/components/i18n/localized-text';

export default function DisputeResolutionPage() {
  return (
    <div className="prose dark:prose-invert max-w-4xl mx-auto">
      <h1>{<LocalizedText value={"Dispute Resolution Process"} />}</h1>
      <p className="lead">
        {<LocalizedText value={"\r\n        At Wayones, we strive to ensure every trade is smooth and successful. However, disagreements can sometimes occur. Our dispute resolution process is designed to provide a fair and impartial outcome when they do.\r\n      "} />}</p>

      <h2>
        <ShieldCheck className="inline-block -mt-1 mr-2" /> {<LocalizedText value={" What is a Dispute?\r\n      "} />}</h2>
      <p>
        {<LocalizedText value={"\r\n        A dispute can be opened by either the buyer or the seller if they believe the other party has not fulfilled their side of the trade agreement. Common reasons for disputes include:\r\n      "} />}</p>
      <ul>
        <li><strong>{<LocalizedText value={"For Buyers:"} />}</strong> {<LocalizedText value={" The buyer has sent payment, but the seller has not released the cryptocurrency."} />}</li>
        <li><strong>{<LocalizedText value={"For Sellers:"} />}</strong> {<LocalizedText value={" The buyer has marked the trade as \"Paid\" but the seller has not received the payment, or the payment received is incorrect."} />}</li>
        <li><strong>{<LocalizedText value={"General:"} />}</strong> {<LocalizedText value={" Unresponsive trade partner, violation of trade terms, or suspected scam activity."} />}</li>
      </ul>
      <p>
        <strong>{<LocalizedText value={"Note:"} />}</strong> {<LocalizedText value={" A dispute can typically only be opened after a trade has been marked as \"Paid.\"\r\n      "} />}</p>

      <h2>
        <Gavel className="inline-block -mt-1 mr-2" /> {<LocalizedText value={" How the Process Works\r\n      "} />}</h2>
      <ol>
        <li>
          <strong>{<LocalizedText value={"Opening a Dispute:"} />}</strong> {<LocalizedText value={" Within the trade chat, click the \"Open Dispute\" button. You will be asked to provide a reason for the dispute. This action freezes the trade and notifies our moderation team.\r\n        "} />}</li>
        <li>
          <strong>{<LocalizedText value={"Moderator Joins:"} />}</strong> {<LocalizedText value={" A Wayones moderator will join the trade chat. They will have access to all trade details, chat history, and timestamps.\r\n        "} />}</li>
        <li>
          <strong>{<LocalizedText value={"Evidence Submission:"} />}</strong> {<LocalizedText value={" The moderator will ask both parties to provide evidence. For buyers, this is typically a clear proof of payment (e.g., a bank transaction receipt with a transaction ID). For sellers, this may be a statement showing the payment has not been received.\r\n        "} />}</li>
        <li>
          <strong>{<LocalizedText value={"Investigation:"} />}</strong> {<LocalizedText value={" The moderator will carefully review all evidence and communication. They may ask clarifying questions to both parties.\r\n        "} />}</li>
        <li>
          <strong>{<LocalizedText value={"Resolution:"} />}</strong> {<LocalizedText value={" Based on the evidence, the moderator will make a final decision. They will award the escrowed cryptocurrency to the rightful party. If the buyer wins, the crypto is released to them. If the seller wins, the crypto is returned to their wallet from escrow.\r\n        "} />}</li>
      </ol>
      <p>{<LocalizedText value={"The moderator's decision is final and binding."} />}</p>

      <h2>
        <MessageSquare className="inline-block -mt-1 mr-2" /> {<LocalizedText value={" Tips for a Smooth Resolution\r\n      "} />}</h2>
      <ul>
        <li><strong>{<LocalizedText value={"Be Honest and Clear:"} />}</strong> {<LocalizedText value={" Provide truthful information and clear, unedited evidence."} />}</li>
        <li><strong>{<LocalizedText value={"Stay Professional:"} />}</strong> {<LocalizedText value={" Communicate respectfully with the moderator and the other party. Abusive language will not be tolerated."} />}</li>
        <li><strong>{<LocalizedText value={"Be Patient:"} />}</strong> {<LocalizedText value={" Our moderators handle cases as quickly as possible, but a thorough investigation takes time."} />}</li>
        <li><strong>{<LocalizedText value={"Keep Everything on Wayones:"} />}</strong> {<LocalizedText value={" Our moderators can only consider evidence from within the Wayones platform (trade chat, payment details). Any communication outside the platform cannot be used."} />}</li>
      </ul>
      
      <div className="not-prose mt-8">
        <p>{<LocalizedText value={"If you have questions about the dispute process or need to report an issue outside of a trade, please "} />}<Link href="/contact" className="font-semibold underline">{<LocalizedText value={"contact our support team"} />}</Link>.</p>
      </div>
    </div>
  );
}

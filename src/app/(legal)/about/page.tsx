
import { LocalizedText } from '@/components/i18n/localized-text';
export default function AboutPage() {
  return (
    <div className="prose dark:prose-invert max-w-4xl mx-auto">
      <h1>{<LocalizedText value={"About Wayones"} />}</h1>
      <p className="lead">
        {<LocalizedText value={"\r\n        Wayones was founded on the principle that everyone deserves access to the digital economy. We are building a global peer-to-peer marketplace to empower individuals with financial freedom.\r\n      "} />}</p>

      <h2>{<LocalizedText value={"Our Mission"} />}</h2>
      <p>
        {<LocalizedText value={"\r\n        Our mission is to provide a secure, fair, and accessible platform for users to trade digital assets directly. We believe in breaking down the barriers of traditional finance by connecting people through a trusted, decentralized network. By facilitating peer-to-peer transactions, we give our users control over their finances.\r\n      "} />}</p>

      <h2>{<LocalizedText value={"Our Vision"} />}</h2>
      <p>
        {<LocalizedText value={"\r\n        We envision a world where financial services are open and accessible to all, regardless of geographical location or economic status. We are committed to building the tools and infrastructure that empower people to participate in the global digital economy safely and efficiently.\r\n      "} />}</p>

      <h2>{<LocalizedText value={"Our Values"} />}</h2>
      <ul>
        <li><strong>{<LocalizedText value={"Security First:"} />}</strong> {<LocalizedText value={" The safety of our users' assets and data is our highest priority. Our platform is built with multi-layered security, including a robust escrow system, to protect every transaction."} />}</li>
        <li><strong>{<LocalizedText value={"User Empowerment:"} />}</strong> {<LocalizedText value={" We believe in giving users control. Our platform is designed to be intuitive, transparent, and flexible, allowing you to trade on your own terms."} />}</li>
        <li><strong>{<LocalizedText value={"Global Accessibility:"} />}</strong> {<LocalizedText value={" We are dedicated to making digital asset trading available to everyone, everywhere. We support hundreds of payment methods across the globe."} />}</li>
        <li><strong>{<LocalizedText value={"Fairness and Transparency:"} />}</strong> {<LocalizedText value={" We are committed to providing a level playing field. Our dispute resolution process is designed to be impartial and just, ensuring that all users are treated fairly."} />}</li>
      </ul>
    </div>
  );
}

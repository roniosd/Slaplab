import Game from "@/components/Game";

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "SlapLab",
  applicationCategory: "GameApplication",
  operatingSystem: "Any",
  description: "নিজের ছবি দিয়ে খেলার মজার 3D virtual slap reaction game।",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }
};

export default function Home() {
  return (
    <main>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }} />
      <Game />
    </main>
  );
}

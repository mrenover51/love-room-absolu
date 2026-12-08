import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Clock3, MapPin, Route, Sparkles, Utensils } from "lucide-react";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { PremiumButton } from "@/components/shared/premium-button";
import {
  getLocalPageGrade,
  localCities,
  getLocalCity,
  type LocalCity,
} from "@/lib/local-seo/cities";
import { pageMetadata } from "@/lib/seo";
import { siteConfig } from "@/lib/site-config";

export const dynamicParams = false;
export function generateStaticParams() {
  return localCities.map(({ slug }) => ({ ville: slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ ville: string }>;
}): Promise<Metadata> {
  const city = getLocalCity((await params).ville);
  if (!city) return {};
  const grade = getLocalPageGrade(city.slug);
  const strategic =
    city.slug === "epernay"
      ? {
          title: "Love Room près d’Épernay avec spa privatif | Absolu",
          description:
            "À Avize près d’Épernay, découvrez Absolu : une love room pour deux avec baignoire balnéo et sauna infrarouge privatifs, au cœur de la Champagne.",
        }
      : city.slug === "avize"
        ? {
            title: "Love Room Avize | Balnéo & sauna privatifs | Absolu",
            description:
              "Séjournez à Absolu, love room située à Avize au cœur de la Côte des Blancs, avec baignoire balnéo et sauna infrarouge privatifs pour deux.",
          }
        : undefined;
  return pageMetadata({
    title:
      strategic?.title ??
      `Love Room près de ${city.name} avec spa privatif | Absolu`,
    description:
      strategic?.description ??
      `Depuis ${city.name}, rejoignez la Suite Absolu à Avize en ${city.drive}. Love Room avec baignoire balnéo et sauna privatifs pour une escapade à deux.`,
    path: `/love-room/${city.slug}`,
    image: city.image,
    imageAlt: `Ambiance de la Suite Absolu, Love Room accessible depuis ${city.name}`,
    index: grade !== "C",
  });
}

function localFaq(city: LocalCity) {
  return [
    {
      q: `Où se trouve la Love Room la plus proche de ${city.name} ?`,
      a: `La Suite Absolu se trouve au 36 rue Pasteur à Avize, au cœur de la Côte des Blancs. Depuis ${city.name}, comptez ${city.drive} de route dans des conditions habituelles, soit approximativement ${city.distance}.`,
    },
    {
      q: `La baignoire balnéo et le sauna sont-ils privatifs ?`,
      a: "Oui. La baignoire balnéo, le sauna infrarouge, la douche à l’italienne et l’ensemble de la suite sont exclusivement réservés aux deux occupants pendant leur séjour.",
    },
    {
      q: `Que faire avant de venir depuis ${city.name} ?`,
      a: `Vous pouvez notamment prévoir ${city.activities.join(", ")}. Vérifiez les horaires, conditions d’accès et réservations directement auprès de chaque site avant votre déplacement.`,
    },
    {
      q: "Faut-il réserver les restaurants et maisons de champagne ?",
      a: "La réservation est vivement conseillée, particulièrement le vendredi, le samedi et pendant les vendanges. Les horaires et jours d’ouverture évoluent : contactez toujours l’établissement choisi.",
    },
    {
      q: `Peut-on réserver la Suite Absolu directement depuis ${city.name} ?`,
      a: "Oui. Consultez les disponibilités sur le site puis envoyez votre demande en direct. Le récapitulatif indique les dates, le nombre de voyageurs et les options sélectionnées.",
    },
  ];
}

function LocalBreadcrumb({ city }: { city: LocalCity }) {
  const url = `${siteConfig.url}/love-room/${city.slug}`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Accueil",
        item: siteConfig.url,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Love Rooms en Champagne",
        item: `${siteConfig.url}/love-room`,
      },
      { "@type": "ListItem", position: 3, name: city.name, item: url },
    ],
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(schema).replaceAll("<", "\\u003c"),
        }}
      />
      <nav
        aria-label="Fil d’Ariane"
        className="text-[.65rem] uppercase tracking-[.18em] text-white/60"
      >
        <ol className="flex flex-wrap items-center gap-3">
          <li>
            <Link href="/">Accueil</Link>
          </li>
          <li aria-hidden>›</li>
          <li>
            <Link href="/love-room">Champagne</Link>
          </li>
          <li aria-hidden>›</li>
          <li aria-current="page">{city.name}</li>
        </ol>
      </nav>
    </>
  );
}

function StrategicLocalGuide({ city }: { city: LocalCity }) {
  if (city.slug === "epernay")
    return (
      <div className="space-y-14 text-[1.03rem] leading-8 text-[#5E564F]">
        <section>
          <h2>Absolu, une love room près d’Épernay</h2>
          <p>
            Absolu est une suite romantique située à Avize, dans la Marne, au
            cœur de la Côte des Blancs. Elle offre une alternative calme au
            centre d’Épernay tout en restant proche de l’avenue de Champagne et
            du vignoble. Le trajet indicatif documenté dans le projet est
            d’environ 15 minutes pour 11 km ; il peut varier selon la
            circulation. La suite est entièrement réservée à deux occupants,
            avec une entrée indépendante et des espaces conçus pour profiter du
            séjour à son propre rythme.
          </p>
        </section>
        <section>
          <h2>Balnéo et sauna privatifs pour votre séjour à deux</h2>
          <p>
            La baignoire balnéo se trouve dans la suite et n’est partagée avec
            aucun autre voyageur. Le sauna infrarouge est lui aussi privatif.
            Avec la douche à l’italienne, le grand lit double et le coin salon,
            ces équipements composent une expérience cohérente pour une nuit
            romantique près d’Épernay. Vous pouvez{" "}
            <Link href="/la-suite" className="underline underline-offset-4">
              découvrir la suite Absolu
            </Link>{" "}
            et ses équipements avant de choisir vos dates.
          </p>
        </section>
        <section>
          <h2>Pourquoi séjourner à Avize plutôt qu’en centre-ville ?</h2>
          <p>
            Avize place le séjour directement dans le paysage de la Côte des
            Blancs. L’ambiance est celle d’un village viticole Grand Cru, avec
            les vignes et les communes champenoises à proximité. Épernay reste
            accessible pour une promenade sur l’avenue de Champagne, une visite
            réservée ou un dîner, puis le retour à Avize permet de retrouver une
            atmosphère plus confidentielle.
          </p>
        </section>
        <section>
          <h2>Préparer une escapade en Champagne</h2>
          <p>
            Depuis Absolu, vous pouvez construire une journée autour d’Épernay,
            d’Avize et des villages de la Côte des Blancs. Consultez le{" "}
            <Link
              href="/guide-touristique"
              className="underline underline-offset-4"
            >
              guide touristique
            </Link>{" "}
            pour les activités et notre sélection de{" "}
            <Link href="/restaurants" className="underline underline-offset-4">
              restaurants autour d’Avize et d’Épernay
            </Link>
            . Les horaires des établissements tiers doivent être vérifiés
            directement auprès d’eux.
          </p>
        </section>
        <section>
          <h2>Réserver directement votre séjour</h2>
          <p>
            Le calendrier en ligne présente les dates disponibles, puis le
            parcours affiche le prix, les options et la taxe de séjour avant
            validation. Consultez les conditions correspondant à votre séjour et{" "}
            <Link href="/reservation" className="underline underline-offset-4">
              voyez les disponibilités
            </Link>{" "}
            lorsque vous êtes prêt à choisir vos dates.
          </p>
        </section>
      </div>
    );
  if (city.slug === "avize")
    return (
      <div className="space-y-14 text-[1.03rem] leading-8 text-[#5E564F]">
        <section>
          <h2>Une love room réellement située à Avize</h2>
          <p>
            Absolu se trouve au 36 rue Pasteur à Avize, dans la Marne. La suite
            s’inscrit dans un village Grand Cru de la Côte des Blancs, entouré
            par le vignoble champenois. Cette localisation précise permet de
            séjourner au calme tout en préparant facilement une découverte
            d’Épernay et des communes voisines.
          </p>
        </section>
        <section>
          <h2>Une suite privative pensée pour deux</h2>
          <p>
            La baignoire balnéo, le sauna infrarouge, la douche à l’italienne,
            le coin salon et le grand lit double se trouvent dans un espace
            indépendant de 35 m². La balnéo et le sauna restent exclusivement
            réservés aux occupants. Retrouvez les photos et le détail des
            installations sur la page{" "}
            <Link href="/la-suite" className="underline underline-offset-4">
              découvrir la suite Absolu
            </Link>
            .
          </p>
        </section>
        <section>
          <h2>Vivre la Côte des Blancs à son rythme</h2>
          <p>
            Avize permet de commencer le séjour dans le vignoble : promenade
            dans le village, parc Vix, coteaux Grand Cru et visites de vignerons
            sur rendez-vous. Cramant, Oger et Le Mesnil-sur-Oger prolongent
            cette ambiance, tandis qu’Épernay apporte l’avenue de Champagne et
            ses maisons. Notre{" "}
            <Link
              href="/guide-touristique"
              className="underline underline-offset-4"
            >
              guide de la Champagne
            </Link>{" "}
            rassemble des idées utiles.
          </p>
        </section>
        <section>
          <h2>Composer une soirée romantique à Avize</h2>
          <p>
            Un dîner réservé à l’avance peut compléter la soirée avant de
            profiter des équipements privatifs. Consultez les{" "}
            <Link href="/restaurants" className="underline underline-offset-4">
              restaurants sélectionnés
            </Link>
            , vérifiez leurs horaires auprès des établissements, puis gardez du
            temps pour la suite.
          </p>
        </section>
        <section>
          <h2>Voir les disponibilités d’Absolu</h2>
          <p>
            La réservation directe permet de choisir les dates, les options et
            le nombre de voyageurs, puis de consulter le récapitulatif complet
            avant validation.{" "}
            <Link href="/reservation" className="underline underline-offset-4">
              Réservez votre séjour
            </Link>{" "}
            dès que votre date est choisie.
          </p>
        </section>
      </div>
    );
  return null;
}

function LongLocalGuide({ city }: { city: LocalCity }) {
  const strategic = <StrategicLocalGuide city={city} />;
  if (strategic) return strategic;
  return (
    <div className="space-y-14 text-[1.03rem] leading-8 text-[#5E564F]">
      <section>
        <h2>Une Love Room accessible depuis {city.name}</h2>
        <p>
          Choisir une Love Room près de {city.name}, ce n’est pas seulement
          chercher une chambre pour une nuit. C’est décider de créer une vraie
          coupure, assez proche pour partir facilement et suffisamment
          dépaysante pour modifier le rythme de la journée. La Suite Absolu est
          installée à Avize, dans la {city.region}. Le trajet depuis {city.name}{" "}
          représente {city.drive}, soit environ {city.distance}, selon le point
          de départ, la circulation et l’itinéraire retenu. Cette proximité
          permet d’imaginer un séjour spontané, un anniversaire, une surprise ou
          simplement un temps réservé au couple sans consacrer une demi-journée
          au transport. À l’arrivée, la voiture reste dehors et la parenthèse
          commence : espace indépendant, ambiance feutrée, baignoire balnéo
          conçue pour deux et sauna infrarouge privatif. Le passage de{" "}
          {city.landmark} à l’univers intérieur d’Absolu donne au séjour une
          progression naturelle, entre découverte locale et ralentissement.
        </p>
      </section>
      <section>
        <h2>Pourquoi quitter {city.name} pour Avize le temps d’une nuit ?</h2>
        <p>
          La meilleure raison tient dans un changement de décor maîtrisé. Depuis{" "}
          {city.name}, il est possible de {city.angle}, sans organiser un voyage
          complexe. Avize possède une identité forte : un village Grand Cru
          dessiné par le vignoble, des rues à taille humaine et une situation
          centrale sur la Côte des Blancs. La destination reste vivante mais ne
          produit pas l’agitation d’un grand centre urbain. On peut arriver
          après une journée de travail, prendre le temps de s’installer, puis
          oublier les horaires. La suite a été pensée comme un espace autonome :
          le coin salon, la literie, la salle d’eau, le sauna et la baignoire
          balnéo se répondent sans imposer un programme. Cette liberté distingue
          une Love Room d’un séjour hôtelier classique. Pour un couple venant de{" "}
          {city.name}, elle offre une distance juste : le quotidien demeure
          assez proche pour simplifier le départ, mais l’atmosphère viticole
          d’Avize crée immédiatement la sensation d’être ailleurs.
        </p>
      </section>
      <section>
        <h2>
          Un itinéraire romantique entre {city.name} et la Côte des Blancs
        </h2>
        <p>
          Le trajet peut devenir une partie de l’expérience plutôt qu’une simple
          liaison. Avant de prendre la route, prévoyez {city.walk}. Gardez
          ensuite une marge pour rouler sans précipitation, particulièrement à
          la tombée du jour, pendant les vendanges ou lorsque les petites routes
          viticoles sont fréquentées. À l’approche d’Avize, le paysage s’ouvre
          sur les rangs de chardonnay et les villages de la Côte des Blancs. Une
          halte panoramique à Cramant ou une courte marche dans Avize apporte un
          sas agréable avant l’installation. Les temps annoncés sur cette page
          restent indicatifs : météo, travaux, circulation et point de départ
          précis dans {city.name} peuvent les modifier. Le plus confortable
          consiste à vérifier l’itinéraire le jour même, à confirmer votre heure
          d’arrivée et à réserver les visites éventuelles. Cette organisation
          légère protège ce qui compte vraiment : ne pas transformer une
          escapade en course et conserver de l’espace pour l’imprévu.
        </p>
      </section>
      <section>
        <h2>Une expérience bien-être entièrement privative</h2>
        <p>
          À Absolu, les équipements de détente ne sont pas partagés avec
          d’autres voyageurs. La baignoire balnéo accueille le couple dans la
          suite elle-même ; le sauna infrarouge reste disponible au rythme de
          votre soirée ; la douche à l’italienne permet d’alterner chaleur, eau
          et repos. Cette configuration évite les créneaux de spa collectif, les
          déplacements dans des couloirs et la présence d’autres clients. Depuis{" "}
          {city.name}, on vient précisément chercher cette intimité simple.
          L’ambiance lumineuse peut rester naturelle ou devenir plus
          enveloppante, avec des nuances colorées qui transforment la perception
          des espaces. Le grand lit double et le coin salon prolongent la
          détente sans rupture. Il ne s’agit pas d’accumuler des activités, mais
          de retrouver une disponibilité mutuelle : parler, écouter de la
          musique, prendre un café, se reposer et profiter des installations.
          Pour préserver le confort, pensez à vous hydrater, à utiliser le sauna
          de façon raisonnable et à respecter toute contre-indication médicale
          personnelle.
        </p>
      </section>
      <section>
        <h2>Activités autour de {city.name} avant votre séjour</h2>
        <p>
          Une escapade réussie peut commencer plusieurs heures avant l’ouverture
          de la porte de la suite. Autour de {city.name}, trois idées
          structurent facilement la journée : {city.activities[0]},{" "}
          {city.activities[1]} et {city.activities[2]}. La première permet
          d’entrer dans l’identité du territoire ; la deuxième apporte un moment
          de marche ou de culture ; la troisième complète la découverte par une
          expérience plus directement champenoise. Ne cherchez pas
          nécessairement à tout faire. Un seul lieu bien choisi, suivi d’un
          déjeuner tranquille et d’un trajet sans urgence vers Avize, produit
          souvent un meilleur souvenir qu’un programme trop dense. Les maisons
          de champagne et domaines viticoles reçoivent fréquemment sur
          réservation. Les musées, sites patrimoniaux et activités saisonnières
          peuvent modifier leurs horaires. Consultez donc les informations
          officielles avant le départ depuis {city.name}. Si une dégustation est
          prévue, désignez un conducteur qui ne consomme pas d’alcool ou
          choisissez une solution de transport adaptée.
        </p>
      </section>
      <section>
        <h2>Que découvrir autour d’Avize ?</h2>
        <p>
          Une fois sur la Côte des Blancs, le paysage suffit déjà à donner une
          direction. Le parc Vix offre une pause verte dans Avize. Cramant
          dévoile un point de vue ample sur le vignoble. Le Mesnil-sur-Oger et
          Oger prolongent la découverte des villages Grand Cru, tandis
          qu’Épernay et son avenue de Champagne restent à une quinzaine de
          minutes. Pour un séjour depuis {city.name}, l’intérêt est de pouvoir
          adapter le programme à l’envie du moment : patrimoine viticole,
          promenade courte, visite réservée chez un producteur ou simple café en
          terrasse. Les dégustations ne sont jamais une obligation pour
          apprécier la Champagne. Les lignes de vignes, la lumière sur les
          coteaux, les villages et les chemins offrent déjà une expérience
          paysagère. Le lendemain, une boucle différente du trajet aller permet
          de prolonger la parenthèse avant le retour. Là encore, vérifiez
          l’accessibilité des chemins, respectez les parcelles privées et restez
          attentif aux engins agricoles.
        </p>
      </section>
      <section>
        <h2>Restaurants pour compléter une soirée à deux</h2>
        <p>
          Pour dîner autour de votre escapade, les pistes les plus cohérentes
          depuis {city.name} sont {city.restaurants[0]}, {city.restaurants[1]}{" "}
          et {city.restaurants[2]}. Ces noms servent de points de départ à votre
          recherche, pas de garantie de disponibilité ni de partenariat avec
          Absolu. Les cartes, chefs, horaires et jours de fermeture peuvent
          évoluer. Consultez le site officiel du restaurant, vérifiez l’adresse
          et réservez directement avant de vous déplacer. Les Avisés à Avize
          propose une expérience de table contemporaine signalée par le Guide
          Michelin ; à Épernay, Symbiose et La Grillade Gourmande constituent
          d’autres options documentées. Reims élargit encore le choix pour les
          voyageurs qui passent par la cité des sacres. Vous pouvez aussi
          privilégier un déjeuner sur le parcours puis une soirée plus calme
          dans la suite. Cette formule évite de reprendre la route après
          l’installation et laisse davantage de temps aux équipements privatifs.
        </p>
      </section>
      <section>
        <h2>Organiser le trajet depuis {city.name}</h2>
        <p>
          La durée de référence est de {city.drive} pour près de {city.distance}
          . Elle ne constitue pas une promesse : partez avec une marge,
          consultez les conditions en temps réel et tenez compte des
          manifestations locales. L’adresse d’arrivée est 36 rue Pasteur, 51190
          Avize. Préparez-la dans votre application de navigation avant le
          départ et conservez les informations de réservation accessibles hors
          connexion. Si vous venez un vendredi soir, pendant une période de
          travaux ou au moment des vendanges, ajoutez du temps. Si votre journée
          comprend une dégustation, la règle est simple : aucune consommation
          d’alcool pour la personne qui conduit. Depuis {city.name}, un taxi ou
          un chauffeur peut aussi être envisagé, mais sa disponibilité doit être
          confirmée en avance, surtout la nuit. Une organisation responsable ne
          diminue pas la spontanéité du séjour ; elle évite au contraire les
          décisions tardives et permet à chacun de profiter sereinement de la
          Champagne.
        </p>
      </section>
      <section>
        <h2>Préparer une surprise romantique sans surcharge</h2>
        <p>
          Une surprise réussie repose davantage sur l’attention que sur la
          quantité. Pour un départ depuis {city.name}, commencez par choisir une
          date réaliste, puis bloquez le temps de trajet et une seule activité
          locale. Préparez une tenue confortable, les effets personnels utiles
          et, si vous le souhaitez, un message écrit ou une playlist. Évitez de
          révéler des détails logistiques au dernier moment si cela risque de
          créer du stress. La réservation directe permet de vérifier les
          disponibilités et les options avant le départ. Une fois dans la suite,
          laissez le programme respirer : temps d’installation, découverte des
          équipements, pause, dîner et sommeil. Absolu convient précisément à ce
          rythme lent. Les lumières, la chaleur du sauna et l’eau de la
          baignoire balnéo construisent l’atmosphère sans mise en scène
          compliquée. En quittant {city.name}, l’objectif n’est pas de performer
          un week-end parfait, mais de rendre possible un moment réellement
          partagé.
        </p>
      </section>
      <section>
        <h2>Réserver votre Love Room près de {city.name}</h2>
        <p>
          Consultez le calendrier de réservation pour sélectionner votre
          période, le nombre de voyageurs et les éventuelles options. Relisez
          les horaires d’arrivée et de départ, les conditions d’annulation et
          les informations pratiques avant de confirmer. Les disponibilités
          peuvent changer rapidement pour les samedis, jours fériés, fêtes et
          périodes touristiques. En réservant directement, vous disposez d’un
          parcours clair vers la Suite Absolu, à Avize, et d’un interlocuteur
          identifié pour les questions liées au séjour. Depuis {city.name}, la
          proximité de {city.drive} rend possible une nuit, mais rien n’empêche
          de construire une journée complète autour du trajet, de{" "}
          {city.landmark} et des paysages de la Côte des Blancs. La meilleure
          date n’est pas nécessairement la plus lointaine : c’est celle que vous
          pouvez réellement préserver pour vous deux. Une fois choisie, il ne
          reste qu’à préparer la route et à laisser la parenthèse commencer.
        </p>
      </section>
    </div>
  );
}

export default async function CityPage({
  params,
}: {
  params: Promise<{ ville: string }>;
}) {
  const city = getLocalCity((await params).ville);
  if (!city) notFound();
  const faq = localFaq(city);
  const canonical = `${siteConfig.url}/love-room/${city.slug}`;
  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${canonical}#webpage`,
        url: canonical,
        name: `Love Room près de ${city.name}`,
        inLanguage: "fr-FR",
        isPartOf: { "@id": `${siteConfig.url}/#website` },
        about: { "@id": `${siteConfig.url}/#lodging` },
      },
      {
        "@type": "FAQPage",
        "@id": `${canonical}/#faq`,
        mainEntity: faq.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a },
        })),
      },
    ],
  };
  const index = localCities.indexOf(city);
  const nearby = [
    localCities[(index + 1) % localCities.length],
    localCities[(index + 7) % localCities.length],
    localCities[(index + 13) % localCities.length],
  ];
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(schema).replaceAll("<", "\\u003c"),
        }}
      />
      <Header />
      <main>
        <section className="relative flex min-h-[78svh] items-end overflow-hidden pb-16 pt-32">
          <Image
            src={city.image}
            alt={`Suite romantique Absolu accessible depuis ${city.name}`}
            fill
            preload
            fetchPriority="high"
            sizes="100vw"
            className={`object-cover ${city.imagePosition}`}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-black/20" />
          <div className="page-shell relative">
            <LocalBreadcrumb city={city} />
            <p className="eyebrow mt-9 text-[#C9A86A]">
              À {city.drive} de {city.name}
            </p>
            <h1 className="mt-4 max-w-5xl font-heading text-6xl leading-none sm:text-7xl lg:text-8xl">
              {city.slug === "epernay"
                ? "Love Room près d’Épernay avec spa privatif"
                : city.slug === "avize"
                  ? "Love Room à Avize avec balnéo et sauna privatifs"
                  : `Love Room près de ${city.name}`}
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-8 text-white/75">
              Une suite avec baignoire balnéo et sauna privatifs à Avize, pour
              transformer une simple nuit en véritable parenthèse à deux.
            </p>
            {(city.slug === "epernay" || city.slug === "avize") && (
              <div className="mt-8 flex flex-wrap gap-3">
                <PremiumButton href="/reservation">
                  Voir les disponibilités
                </PremiumButton>
                <PremiumButton href="/la-suite" variant="outline">
                  Découvrir la suite
                </PremiumButton>
              </div>
            )}
          </div>
        </section>
        <section className="bg-[#F6F2EC] py-20 text-[#201B18]">
          <div className="page-shell">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-black/10 p-5">
                <Clock3 className="size-5 text-[#8B6B36]" />
                <p className="mt-3 text-sm">{city.drive}</p>
              </div>
              <div className="rounded-2xl border border-black/10 p-5">
                <Route className="size-5 text-[#8B6B36]" />
                <p className="mt-3 text-sm">Environ {city.distance}</p>
              </div>
              <div className="rounded-2xl border border-black/10 p-5">
                <MapPin className="size-5 text-[#8B6B36]" />
                <p className="mt-3 text-sm">Destination : Avize</p>
              </div>
            </div>
            <article className="mx-auto mt-20 max-w-4xl [&_h2]:mb-5 [&_h2]:font-heading [&_h2]:text-4xl [&_h2]:text-[#201B18]">
              <LongLocalGuide city={city} />
            </article>
          </div>
        </section>
        <section className="bg-[#111] py-20">
          <div className="page-shell grid gap-10 lg:grid-cols-2">
            <div>
              <p className="eyebrow text-[#C9A86A]">Idées locales</p>
              <h2 className="mt-4 font-heading text-4xl">
                Autour de {city.name}
              </h2>
              <ul className="mt-8 space-y-4">
                {city.activities.map((a, keyIndex) => (
                  <li
                    key={`${a}-${keyIndex}`}
                    className="flex gap-3 text-white/65"
                  >
                    <Sparkles className="mt-1 size-4 shrink-0 text-[#C9A86A]" />
                    {a}
                  </li>
                ))}
              </ul>
              <h3 className="mt-12 font-heading text-3xl">
                Restaurants à explorer
              </h3>
              <ul className="mt-6 space-y-4">
                {city.restaurants.map((r, keyIndex) => (
                  <li
                    key={`${r}-${keyIndex}`}
                    className="flex gap-3 text-white/65"
                  >
                    <Utensils className="mt-1 size-4 shrink-0 text-[#C9A86A]" />
                    {r}
                  </li>
                ))}
              </ul>
              <p className="mt-6 text-xs leading-6 text-white/45">
                Informations à vérifier auprès des établissements. Réservation
                conseillée. L’abus d’alcool est dangereux pour la santé.
              </p>
            </div>
            <iframe
              title={`Carte de l’itinéraire entre ${city.name} et la Suite Absolu à Avize`}
              src={`https://www.google.com/maps?q=${encodeURIComponent(`36 rue Pasteur 51190 Avize depuis ${city.name}`)}&output=embed`}
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              className="min-h-[520px] w-full border-0"
              allowFullScreen
            />
          </div>
        </section>
        <section className="bg-[#F6F2EC] py-20 text-[#201B18]">
          <div className="page-shell mx-auto max-w-4xl">
            <p className="eyebrow text-[#896935]">Questions pratiques</p>
            <h2 className="mt-4 font-heading text-5xl">
              FAQ depuis {city.name}
            </h2>
            <div className="mt-10 divide-y divide-black/10">
              {faq.map((item, keyIndex) => (
                <details key={`${item.q}-${keyIndex}`}>
                  <summary className="cursor-pointer py-5 font-heading text-2xl">
                    {item.q}
                  </summary>
                  <p className="max-w-3xl pb-6 leading-8 text-[#5E564F]">
                    {item.a}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-[#090909] py-20 text-center">
          <div className="page-shell">
            <h2 className="font-heading text-5xl">
              Votre parenthèse depuis {city.name}
            </h2>
            <p className="mx-auto mt-5 max-w-2xl text-white/60">
              Vérifiez les disponibilités et réservez votre séjour en direct
              dans la Suite Absolu.
            </p>
            <PremiumButton href="/reservation" className="mt-8">
              Voir les disponibilités
            </PremiumButton>
            <div className="mt-14 flex flex-wrap justify-center gap-4 text-sm text-white/45">
              {nearby.map((item) => (
                <Link
                  key={item.slug}
                  href={`/love-room/${item.slug}`}
                  className="hover:text-white"
                >
                  Love Room près de {item.name}
                </Link>
              ))}
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

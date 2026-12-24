import Link from "next/link";

export default function Home() {
  return (
    <main className="landing">
      <div className="hall-sconces" aria-hidden="true" />
      <div className="hall-grain" aria-hidden="true" />
      <div className="hall-curtain-l" aria-hidden="true" />
      <div className="hall-curtain-r" aria-hidden="true" />

      <section className="landing-programme slide-in">
        <div className="aperture-reg tl" aria-hidden="true" />
        <div className="aperture-reg tr" aria-hidden="true" />
        <div className="aperture-reg bl" aria-hidden="true" />
        <div className="aperture-reg br" aria-hidden="true" />

        <p className="landing-kicker">Cinéma Grand Palais · Doors Open Soon</p>
        <div className="landing-rule" aria-hidden="true" />
        <h1 className="landing-title">Lights down, on the hour.</h1>
        <p className="landing-copy">
          Find your seat before the curtain lifts. The reel rolls for everyone
          at once—then a hush when the credits fall, and a quiet salon to
          linger in afterward.
        </p>

        <ol className="landing-ritual-steps">
          <li>
            <span>I</span> Lobby
          </li>
          <li>
            <span>II</span> Feature
          </li>
          <li>
            <span>III</span> Hush
          </li>
          <li>
            <span>IV</span> The Salon
          </li>
          <li>
            <span>V</span> Fin
          </li>
        </ol>

        <Link className="landing-link" href="/premiere/demo">
          Step Into the Lobby
        </Link>
      </section>
    </main>
  );
}

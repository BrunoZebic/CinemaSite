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

        <p className="landing-kicker">Velvet Grand Palais · Synchronized Screening</p>
        <div className="landing-rule" aria-hidden="true" />
        <h1 className="landing-title">Cinema, together, on the hour.</h1>
        <p className="landing-copy">
          Take your seat before curtain. Watch in lockstep with the room, hold
          the stillness when the reel concludes, then gather in the salon
          ledger.
        </p>

        <ol className="landing-ritual-steps">
          <li>
            <span>I</span> Curtain
          </li>
          <li>
            <span>II</span> Live Projection
          </li>
          <li>
            <span>III</span> Silence
          </li>
          <li>
            <span>IV</span> Salon Ledger
          </li>
          <li>
            <span>V</span> Archive
          </li>
        </ol>

        <Link className="landing-link" href="/premiere/demo">
          Enter Screening Hall
        </Link>
      </section>
    </main>
  );
}

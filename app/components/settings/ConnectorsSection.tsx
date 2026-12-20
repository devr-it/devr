import { primaryButton, SectionHeader } from './ui';

/* Connectors live in the Hub now, next to skills and design systems; this section points there. */
export default function ConnectorsSection() {
  return (
    <>
      <SectionHeader
        title="Connectors"
        description="Services the AI can use while it builds your apps. They are managed in the Hub, next to your skills and design systems."
      />
      <a href="/hub?tab=connectors" className={primaryButton}>
        <span aria-hidden="true" className="i-ph:graph" /> Open Connectors in the Hub
      </a>
    </>
  );
}

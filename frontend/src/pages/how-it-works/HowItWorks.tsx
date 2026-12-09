import { motion, MotionConfig } from "framer-motion";
import { ArrowRight, BellRing, CalendarCheck2, MessagesSquare, Workflow } from "lucide-react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import { PageHeader } from "../../components/PageHeader";
import { useApi } from "../../hooks/useApi";
import { FlowCanvas } from "./FlowCanvas";
import { QUESTIONS } from "./flowModel";
import { PlatformResources, WhereItRuns } from "./WhereItRuns";

const PILLARS = [
  { icon: CalendarCheck2, title: "One update, every Monday", text: "The four answers per region, published by one job and delivered to Teams — no spreadsheet stitching across two ERPs.", to: "/weekly", cta: "Weekly Update" },
  { icon: MessagesSquare, title: "Ask the follow-up", text: "Natural-language questions over the same governed gold tables, with the SQL shown and the rows filtered to your view.", to: "/chat", cta: "Chat" },
  { icon: BellRing, title: "Alerts that get owned", text: "Watch items with SLAs, escalation and a full event history; the agent explains, you confirm.", to: "/alerting", cta: "Alerting & Teams" },
];

function Hero() {
  return (
    <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: "easeOut" }}
      className="glass relative overflow-hidden rounded-2xl p-5 md:p-6" data-testid="hero">
      <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full"
        style={{ background: "radial-gradient(circle, hsl(var(--primary) / 0.22), transparent 65%)" }} />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 h-64 w-64 rounded-full"
        style={{ background: "radial-gradient(circle, hsl(var(--db-teal) / 0.14), transparent 65%)" }} />
      <p className="relative max-w-4xl text-ui-xl font-extrabold leading-snug tracking-tight md:text-ui-2xl">
        Two ERPs, one Global MDM, three regions.{" "}
        <span style={{ backgroundImage: "linear-gradient(90deg, hsl(var(--primary-strong)), hsl(var(--db-teal)))", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>
          One trusted weekly update
        </span>{" "}— with the follow-up questions answered on the same governed numbers.
      </p>
      <div className="relative mt-5 grid gap-3 md:grid-cols-3">
        {PILLARS.map((p, i) => (
          <motion.div key={p.title} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: "easeOut", delay: 0.15 + i * 0.07 }}
            whileHover={{ y: -2 }} className="rounded-xl border border-border/80 bg-card/50 p-3.5">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-primary/12 text-primary"><p.icon size={15} /></span>
              <span className="text-ui-sm font-bold">{p.title}</span>
            </div>
            <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">{p.text}</p>
            <Link to={p.to} className="mt-2 inline-flex items-center gap-1 text-ui-xs font-semibold text-primary hover:underline">
              {p.cta} <ArrowRight size={12} />
            </Link>
          </motion.div>
        ))}
      </div>
    </motion.section>
  );
}

function FourQuestions() {
  return (
    <Card title="The four questions every update answers" delay={3} testId="four-questions"
      subtitle="Per region (Americas · EEMEA · APAC), every week, from the same gold facts the chat and the Teams card use.">
      <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {QUESTIONS.map((q, i) => (
          <motion.li key={q.n} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: 0.1 + i * 0.06 }}
            className="rounded-xl border border-border/80 bg-card/40 p-3.5" data-testid="question">
            <div className="flex items-center gap-2">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary text-ui-2xs font-extrabold text-primary-foreground">{q.n}</span>
              <q.icon size={14} className="text-primary" aria-hidden />
              <span className="text-ui-sm font-bold leading-tight">{q.title}</span>
            </div>
            <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">{q.text}</p>
          </motion.li>
        ))}
      </ol>
    </Card>
  );
}

/** The app's intro: hero, the animated four-lane flow + steps, the four questions, and Where it runs. */
export default function HowItWorks() {
  const resources = useApi<PlatformResources>("/platform/resources");
  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-5" data-testid="how-it-works">
        <PageHeader eyebrow="Stryker · use case 12" title="How It Works" icon={<Workflow size={18} />} meta={resources.error ? null : resources}
          why="A global Division Head needs one weekly view of channel revenue across Oracle NetSuite and Microsoft Dynamics 365, conformed through the Global MDM. This app publishes it every Monday, explains what moved and lets every reader ask the next question." />
        <Hero />
        <Card title="From two ERPs to one Monday update" delay={2}
          subtitle="Sources (grey) land in Unity Catalog (teal); one weekly job publishes into Lakebase and Teams (orange); the app (blue) reads, asks and explains. Numbers match the steps below.">
          <FlowCanvas />
        </Card>
        <FourQuestions />
        <WhereItRuns state={resources} />
      </div>
    </MotionConfig>
  );
}

// Stage 28 (capstone): the final architecture, checked by reusing the earlier stages' checks.
// Database (14), alarms and trail (18), GitHub deploy trust (21), ECS (23), CloudFront (26), defence (27).
// The EC2-era checks (7–17) are left out: by now the API runs on ECS and tt-web-asg is empty.
// Every FAIL still points at the lesson page where that part was taught.
import s14 from "../14-rds/verify.mjs";
import s18 from "../18-monitoring/verify.mjs";
import s21 from "../21-cicd/verify.mjs";
import s23 from "../23-ecs/verify.mjs";
import s26 from "../26-dns-https/verify.mjs";
import s27 from "../27-defence/verify.mjs";

const PARTS = [
  { stage: 14, checks: s14, ids: ["s14.db.private", "s14.db.encrypted", "s14.db.backups", "s14.db.secret", "s14.sg.app-only"] },
  { stage: 18, checks: s18, ids: ["s18.sns.confirmed", "s18.alarm.unhealthy-hosts", "s18.alarm.alb-5xx", "s18.alarm.db-storage", "s18.trail.logging", "s18.events.sg-changes"] },
  { stage: 21, checks: s21, ids: ["s21.oidc.provider", "s21.role.trust"] },
  { stage: 23, checks: s23, ids: null },
  { stage: 26, checks: s26, ids: null },
  { stage: 27, checks: s27, ids: null },
];

export default function checks() {
  return PARTS.flatMap(({ stage, checks: make, ids }) => {
    const memo = {};
    return make()
      .filter((c) => !ids || ids.includes(c.id))
      .map((c) => ({
        id: c.id.replace(/^s\d+\./, `s28.s${stage}.`),
        title: `Stage ${stage}: ${c.title}`,
        run: (ctx) => c.run({ ...ctx, memo }),
      }));
  });
}

import { prisma } from "./prisma";
import { yearRange } from "./finance";

/**
 * 헌금자별 결산: 한 해 동안 교인마다 얼마를 드렸는지.
 *
 * 헌금은 대표 헌금자(Offering.memberId) 앞으로 센다. 기부금영수증과 같은 기준이다.
 * 함께 드린 교인(OfferingGiver)에게는 금액을 나눠 세지 않는다. 금액을 나누려면 헌금을 나눈다.
 */

export type GiverRow = {
  memberId: string;
  name: string;
  code: string;
  position: string | null;
  districtName: string | null;
  count: number;
  total: number;
  /** 기부금영수증에 들어가는 금액 */
  deductible: number;
  /** 헌금 항목 이름 → 금액 */
  byAccount: Record<string, number>;
};

export type GiverSummary = {
  rows: GiverRow[];
  /** 교인과 잇지 않은 헌금 (무명, 적힌 이름만 있는 것) */
  unassigned: { count: number; total: number };
  /** 이 해에 쓰인 헌금 항목 (정렬 순서대로) */
  accounts: string[];
  total: number;
};

export async function getGiverSummary(churchId: string, year: number): Promise<GiverSummary> {
  const [offerings, accountList] = await Promise.all([
    prisma.offering.findMany({
      where: { churchId, date: yearRange(year) },
      select: { amount: true, memberId: true, account: { select: { name: true, deductible: true } } },
    }),
    prisma.account.findMany({
      where: { churchId, type: "INCOME" },
      orderBy: { sortOrder: "asc" },
      select: { name: true },
    }),
  ]);

  const byMember = new Map<string, Omit<GiverRow, "name" | "code" | "position" | "districtName">>();
  const unassigned = { count: 0, total: 0 };
  const used = new Set<string>();
  let total = 0;

  for (const o of offerings) {
    total += o.amount;
    used.add(o.account.name);
    if (!o.memberId) {
      unassigned.count++;
      unassigned.total += o.amount;
      continue;
    }
    const row = byMember.get(o.memberId) ?? { memberId: o.memberId, count: 0, total: 0, deductible: 0, byAccount: {} };
    row.count++;
    row.total += o.amount;
    if (o.account.deductible) row.deductible += o.amount;
    row.byAccount[o.account.name] = (row.byAccount[o.account.name] ?? 0) + o.amount;
    byMember.set(o.memberId, row);
  }

  const members = await prisma.member.findMany({
    where: { churchId, id: { in: [...byMember.keys()] } },
    select: { id: true, name: true, code: true, position: true, district: { select: { name: true } } },
  });
  const info = new Map(members.map((m) => [m.id, m]));

  const rows: GiverRow[] = [...byMember.values()]
    .map((r) => {
      const m = info.get(r.memberId);
      return {
        ...r,
        name: m?.name ?? "(지워진 교인)",
        code: m?.code ?? "",
        position: m?.position ?? null,
        districtName: m?.district?.name ?? null,
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "ko"));

  const ordered = accountList.map((a) => a.name).filter((n) => used.has(n));
  const rest = [...used].filter((n) => !ordered.includes(n));

  return { rows, unassigned, accounts: [...ordered, ...rest], total };
}

import { prisma } from "./prisma";
import { getGiverSummary } from "./giver-summary";

/**
 * 한 해 기부금영수증을 받아야 할 교인들 (영수증 대상 헌금이 있는 교인).
 * 관리자가 한꺼번에 발급하거나 신청 안내를 보낼 때 쓴다.
 */
export type ReceiptTarget = {
  memberId: string;
  name: string;
  code: string;
  deductible: number;
  receipt: { id: string; status: string } | null;
  /** 이번 또는 예전 영수증에 주민등록번호가 저장되어 있는지 */
  hasRegNo: boolean;
  /** 앱에 로그인할 수 있는 계정이 있는지 (알림을 받을 수 있는지) */
  hasAccount: boolean;
};

export async function getReceiptTargets(churchId: string, year: number): Promise<ReceiptTarget[]> {
  const summary = await getGiverSummary(churchId, year);
  const rows = summary.rows.filter((r) => r.deductible > 0);
  const ids = rows.map((r) => r.memberId);
  if (ids.length === 0) return [];

  const [receipts, saved, users] = await Promise.all([
    prisma.donationReceipt.findMany({
      where: { churchId, year, memberId: { in: ids } },
      select: { id: true, memberId: true, status: true },
    }),
    prisma.donationReceipt.findMany({
      where: { churchId, memberId: { in: ids }, donorRegNoEnc: { not: null } },
      select: { memberId: true },
      distinct: ["memberId"],
    }),
    prisma.user.findMany({
      where: { churchId, memberId: { in: ids }, status: "ACTIVE" },
      select: { memberId: true },
    }),
  ]);
  const receiptOf = new Map(receipts.map((r) => [r.memberId, { id: r.id, status: r.status }]));
  const withRegNo = new Set(saved.map((s) => s.memberId));
  const withAccount = new Set(users.map((u) => u.memberId));

  return rows.map((r) => ({
    memberId: r.memberId,
    name: r.name,
    code: r.code,
    deductible: r.deductible,
    receipt: receiptOf.get(r.memberId) ?? null,
    hasRegNo: withRegNo.has(r.memberId),
    hasAccount: withAccount.has(r.memberId),
  }));
}

/** 가장 최근 영수증에 저장된 주민등록번호(암호화된 값). 다음 해 발급에 다시 쓴다. */
export async function savedRegNoEnc(memberId: string): Promise<string | null> {
  const last = await prisma.donationReceipt.findFirst({
    where: { memberId, donorRegNoEnc: { not: null } },
    orderBy: [{ year: "desc" }, { requestedAt: "desc" }],
    select: { donorRegNoEnc: true },
  });
  return last?.donorRegNoEnc ?? null;
}

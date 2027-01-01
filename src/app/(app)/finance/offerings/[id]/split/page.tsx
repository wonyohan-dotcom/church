import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireFinance } from "@/lib/auth";
import { safeBack } from "@/lib/back";
import { won, ymd } from "@/lib/format";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/constants";
import { Alert, Card, PageHeader } from "@/components/ui";
import type { PickableMember } from "@/components/member-picker";
import { splitOffering } from "../../../actions";
import { SplitForm } from "./split-form";

export const metadata = { title: "헌금 나누기" };

const ERRORS: Record<string, string> = {
  sum: "나눈 금액의 합이 원래 금액과 같아야 합니다.",
  parts: "두 사람 이상에게 나눠야 합니다.",
  amount: "금액은 1원 이상이어야 합니다.",
};

export default async function SplitOfferingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string; to?: string; error?: string }>;
}) {
  const staff = await requireFinance();
  const { id } = await params;
  const sp = await searchParams;
  const back = safeBack(sp.back);

  const [offering, members] = await Promise.all([
    prisma.offering.findFirst({
      where: { id, churchId: staff.churchId },
      include: {
        account: true,
        member: { select: { id: true } },
        coGivers: { select: { memberId: true } },
      },
    }),
    prisma.member.findMany({
      where: { churchId: staff.churchId },
      select: { id: true, name: true, code: true, position: true, status: true, district: { select: { name: true } } },
      orderBy: [{ status: "asc" }, { name: "asc" }],
    }),
  ]);
  if (!offering) notFound();

  const pickable: PickableMember[] = members.map((m) => ({
    id: m.id,
    name: m.name,
    code: m.code,
    position: m.position,
    districtName: [m.district?.name, m.status !== "ACTIVE" ? "비활동" : null].filter(Boolean).join(" · ") || null,
  }));
  const find = (mid: string | null | undefined) => pickable.find((m) => m.id === mid) ?? null;

  // 처음 칸: 지금 헌금자(+ 함께 드린 교인) 또는 결산 화면에서 고른 교인
  const people = [offering.memberId, ...offering.coGivers.map((g) => g.memberId)].filter(Boolean) as string[];
  const to = find(sp.to);
  const initial: { member: PickableMember | null; amount: number }[] = [];
  if (to && to.id !== offering.memberId) {
    initial.push({ member: find(offering.memberId), amount: offering.amount }, { member: to, amount: 0 });
  } else if (people.length >= 2) {
    const each = Math.floor(offering.amount / people.length);
    people.forEach((p, i) =>
      initial.push({ member: find(p), amount: i === 0 ? offering.amount - each * (people.length - 1) : each }),
    );
  } else {
    initial.push({ member: find(offering.memberId), amount: offering.amount }, { member: null, amount: 0 });
  }

  return (
    <>
      <PageHeader
        title="헌금 나누기"
        description="한 번에 들어온 헌금을 여러 사람 몫으로 나눕니다. 나눈 몫은 각자의 헌금 내역과 기부금영수증에 들어갑니다."
        back={back ? { href: back, label: "이전 화면" } : { href: `/finance/offerings/${id}`, label: "헌금 수정" }}
      />

      {sp.error && ERRORS[sp.error] && (
        <div className="mb-5">
          <Alert tone="expense">{ERRORS[sp.error]}</Alert>
        </div>
      )}

      <Card className="mb-5">
        <p className="text-xs font-semibold text-ink-3">나눌 헌금</p>
        <p className="tnum mt-1 text-[1.6rem] font-bold leading-tight text-ink">{won(offering.amount)}</p>
        <p className="tnum mt-1 text-sm text-ink-2">
          {ymd(offering.date)} · {offering.account.name} ·{" "}
          {PAYMENT_METHODS[offering.method as PaymentMethod] ?? offering.method}
          {offering.donorName && ` · 적힌 이름 ${offering.donorName}`}
        </p>
      </Card>

      <SplitForm
        action={splitOffering.bind(null, offering.id, back)}
        total={offering.amount}
        members={pickable}
        initial={initial}
      />
    </>
  );
}

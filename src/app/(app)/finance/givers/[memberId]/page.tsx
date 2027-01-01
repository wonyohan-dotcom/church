import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireFinance } from "@/lib/auth";
import { yearRange } from "@/lib/finance";
import { safeBack, withBack } from "@/lib/back";
import { won, ymd } from "@/lib/format";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/constants";
import { Alert, Card, CardTitle, EmptyState, PageHeader, StatCard } from "@/components/ui";
import { GiverButton, GiverPickerProvider } from "@/components/giver-picker";
import { SubmitButton } from "@/components/form";
import { IconPlus, IconSearch } from "@/components/icons";
import { YearSelect } from "@/components/year-select";
import { assignOfferingTo, convertToOffering } from "../../actions";
import { ToOfferingForm } from "./to-offering-form";

export const metadata = { title: "헌금자별 결산" };

const OK: Record<string, string> = {
  created: "헌금을 추가했습니다.",
  split: "헌금을 나눴습니다.",
  moved: "헌금을 이 교인 앞으로 가져왔습니다.",
  updated: "저장했습니다.",
  deleted: "헌금을 지웠습니다.",
  converted: "헌금으로 바꿨습니다. 기부금영수증 금액에 들어갑니다.",
};

const offeringSelect = {
  id: true,
  date: true,
  amount: true,
  method: true,
  donorName: true,
  note: true,
  memberId: true,
  account: { select: { name: true, deductible: true } },
  member: { select: { id: true, name: true } },
  coGivers: { select: { member: { select: { id: true, name: true } } } },
  bankAlert: { select: { counterparty: true } },
} as const;

export default async function GiverDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ memberId: string }>;
  searchParams: Promise<{ year?: string; back?: string; find?: string; ok?: string; error?: string }>;
}) {
  const staff = await requireFinance();
  const { memberId } = await params;
  const sp = await searchParams;

  const now = new Date();
  const year = Number(sp.year) || now.getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => now.getFullYear() - i);
  const back = safeBack(sp.back) ?? `/finance/givers?year=${year}`;
  const unassigned = memberId === "none";

  const member = unassigned
    ? null
    : await prisma.member.findFirst({
        where: { id: memberId, churchId: staff.churchId },
        select: { id: true, name: true, code: true, position: true, district: { select: { name: true } } },
      });
  if (!unassigned && !member) notFound();

  const inYear = { churchId: staff.churchId, date: yearRange(year) };
  const find = (sp.find ?? "").trim();
  const findAmount = /^[\d,]+$/.test(find) ? Number(find.replace(/,/g, "")) : null;

  const [mine, shared, candidates, members, accounts, issued] = await Promise.all([
    prisma.offering.findMany({
      where: { ...inYear, memberId: unassigned ? null : memberId },
      select: offeringSelect,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: unassigned ? 300 : undefined,
    }),
    // 다른 사람이 대표인데 이 교인도 함께 드린 헌금
    unassigned
      ? Promise.resolve([])
      : prisma.offering.findMany({
          where: { ...inYear, memberId: { not: memberId }, coGivers: { some: { memberId } } },
          select: offeringSelect,
          orderBy: { date: "desc" },
        }),
    // 가져올 만한 다른 입금: 찾는 말이 있으면 그것으로, 없으면 이름이 비슷한 무명 헌금
    unassigned || !member
      ? Promise.resolve([])
      : prisma.offering.findMany({
          where: {
            ...inYear,
            AND: [
              { OR: [{ memberId: null }, { memberId: { not: memberId } }] },
              find
              ? findAmount
                ? { amount: findAmount }
                : {
                    OR: [
                      { donorName: { contains: find, mode: "insensitive" } },
                      { member: { name: { contains: find } } },
                      { note: { contains: find, mode: "insensitive" } },
                    ],
                  }
              : { memberId: null, donorName: { contains: member.name.length >= 3 ? member.name.slice(1) : member.name } },
            ],
          },
          select: offeringSelect,
          orderBy: { date: "desc" },
          take: 50,
        }),
    prisma.member.findMany({
      where: { churchId: staff.churchId },
      select: { id: true, name: true, position: true, status: true, district: { select: { name: true } } },
      orderBy: [{ status: "asc" }, { name: "asc" }],
    }),
    prisma.account.findMany({
      where: { churchId: staff.churchId, type: "INCOME", deductible: true, active: true },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true },
    }),
    unassigned
      ? Promise.resolve(null)
      : prisma.donationReceipt.findFirst({
          where: { churchId: staff.churchId, memberId, year, status: "ISSUED" },
          select: { id: true },
        }),
  ]);

  const total = mine.reduce((s, o) => s + o.amount, 0);
  const deductible = mine.filter((o) => o.account.deductible).reduce((s, o) => s + o.amount, 0);
  // 이 교인 앞으로 적혀 있지만 영수증 대상이 아닌 항목(내부이체·환불 등)
  const left = unassigned ? [] : mine.filter((o) => !o.account.deductible);
  const here = `/finance/givers/${memberId}?year=${year}${find ? `&find=${encodeURIComponent(find)}` : ""}&back=${encodeURIComponent(back)}`;
  const title = unassigned ? "교인과 잇지 않은 헌금" : member!.name;

  type Row = (typeof mine)[number];
  const givers = (o: Row) => [...(o.member ? [o.member] : []), ...o.coGivers.map((g) => g.member)];
  // 은행 문자에 찍힌 입금자. 다른 사람이 대신 넣은 헌금을 알아볼 수 있게 보여 준다.
  const depositor = (o: Row) => {
    const who = o.bankAlert?.counterparty;
    return who && who !== o.donorName && who !== o.member?.name ? `입금자 ${who}` : null;
  };
  const line = (o: Row, actions: React.ReactNode, sub?: string) => (
    <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">
          {o.account.name}
          <span className="tnum ml-2 font-normal text-ink-3">{ymd(o.date)}</span>
        </span>
        <span className="block truncate text-xs text-ink-3">
          {[
            PAYMENT_METHODS[o.method as PaymentMethod] ?? o.method,
            o.donorName && `적힌 이름 ${o.donorName}`,
            depositor(o),
            sub,
            o.note,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="tnum shrink-0 text-sm font-bold text-ink">{won(o.amount)}</span>
      <span className="flex w-full shrink-0 flex-wrap justify-end gap-1.5 sm:w-auto">{actions}</span>
    </li>
  );

  return (
    <GiverPickerProvider
      members={members.map((m) => ({
        id: m.id,
        name: m.name,
        sub: [m.position, m.district?.name, m.status !== "ACTIVE" ? "(비활동)" : null].filter(Boolean).join(" · "),
      }))}
    >
      <PageHeader
        title={title}
        eyebrow={`${year}년 헌금`}
        description={
          unassigned
            ? "누구의 헌금인지 아직 정하지 않은 입금입니다. 교인을 고르거나 여러 사람에게 나눠 주세요."
            : [member!.position, member!.district?.name, `교적번호 ${member!.code}`].filter(Boolean).join(" · ")
        }
        back={{ href: back, label: "헌금자별 결산" }}
        actions={
          <>
            <YearSelect year={year} years={years} basePath={`/finance/givers/${memberId}`} />
            {!unassigned && (
              <Link
                href={withBack(`/finance/offerings/new?memberId=${memberId}&date=${year === now.getFullYear() ? "" : `${year}-12-31`}`, here)}
                className="btn btn-primary"
              >
                <IconPlus width={16} height={16} />
                헌금 추가
              </Link>
            )}
          </>
        }
      />

      {sp.ok && OK[sp.ok] && (
        <div className="mb-5">
          <Alert tone="income">{OK[sp.ok]}</Alert>
        </div>
      )}

      {sp.error === "convert" && (
        <div className="mb-5">
          <Alert tone="warn">바꿀 입금과 헌금 항목을 골라 주세요.</Alert>
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3">
        <StatCard label={`${year}년 합계`} value={won(total)} sub={`${mine.length}건`} tone="income" />
        <StatCard
          label={unassigned ? "정해야 할 건수" : "기부금영수증 대상"}
          value={unassigned ? `${mine.length}건` : won(deductible)}
          sub={left.length > 0 ? `빠진 금액 ${won(total - deductible)}` : undefined}
        />
      </div>

      {left.length > 0 && accounts.length > 0 && (
        <Card padded={false} className="mb-5">
          <div className="p-5 pb-2">
            <CardTitle>영수증에서 빠진 입금 {left.length}건</CardTitle>
            <p className="-mt-2 text-xs leading-relaxed text-ink-3">
              내부이체처럼 헌금이 아닌 항목으로 적혀 있어 기부금영수증에 들어가지 않습니다. 현금으로 받은 헌금을 대신
              입금한 것처럼 실제로는 이 교인의 헌금인 것만 골라 바꿔 주세요. 교회 잔액은 바뀌지 않습니다.
            </p>
            {issued && (
              <p className="mt-2 text-xs font-semibold text-warn">
                {year}년 영수증을 이미 발급했습니다. 바꾼 뒤 영수증을 다시 발급해야 금액이 맞습니다.
              </p>
            )}
          </div>
          <ToOfferingForm
            key={left.map((o) => o.id).join()}
            rows={left.map((o) => ({
              id: o.id,
              amount: o.amount,
              label: `${ymd(o.date)} ${o.account.name}`,
              sub: [depositor(o) ?? (o.donorName && `적힌 이름 ${o.donorName}`), o.note].filter(Boolean).join(" · "),
            }))}
            accounts={accounts}
            action={convertToOffering.bind(null, memberId, here)}
          />
        </Card>
      )}

      <Card padded={false} className="mb-5">
        <div className="p-5 pb-2">
          <CardTitle>{unassigned ? "정하지 않은 입금" : "드린 헌금"}</CardTitle>
        </div>
        {mine.length === 0 ? (
          <p className="px-5 pb-6 text-center text-sm text-ink-3">{year}년 기록이 없습니다.</p>
        ) : (
          <ul className="divide-y divide-line">
            {mine.map((o) =>
              line(
                o,
                <>
                  <GiverButton
                    offeringId={o.id}
                    giverIds={givers(o).map((g) => g.id)}
                    title={`${o.account.name} · ${won(o.amount)}`}
                    writtenName={o.donorName}
                    className="btn btn-ghost btn-sm"
                  >
                    {unassigned ? "교인 고르기" : "다른 사람으로"}
                  </GiverButton>
                  <Link href={withBack(`/finance/offerings/${o.id}/split`, here)} className="btn btn-ghost btn-sm">
                    금액 나누기
                  </Link>
                  <Link href={withBack(`/finance/offerings/${o.id}`, here)} className="btn btn-quiet btn-sm">
                    수정
                  </Link>
                </>,
                o.coGivers.length ? `함께: ${o.coGivers.map((g) => g.member.name).join(", ")}` : undefined,
              ),
            )}
          </ul>
        )}
      </Card>

      {shared.length > 0 && (
        <Card padded={false} className="mb-5">
          <div className="p-5 pb-2">
            <CardTitle>함께 드린 헌금</CardTitle>
            <p className="-mt-2 text-xs text-ink-3">
              다른 분이 대표로 되어 있어 이 교인 합계에는 들어가지 않습니다. 나누면 이 교인 몫이 생깁니다.
            </p>
          </div>
          <ul className="divide-y divide-line">
            {shared.map((o) =>
              line(
                o,
                <Link href={withBack(`/finance/offerings/${o.id}/split?to=${memberId}`, here)} className="btn btn-ghost btn-sm">
                  금액 나누기
                </Link>,
                `대표 ${o.member?.name ?? "무명"}`,
              ),
            )}
          </ul>
        </Card>
      )}

      {!unassigned && (
        <Card padded={false} className="mb-5">
          <div className="p-5 pb-3">
            <CardTitle>다른 입금 가져오기</CardTitle>
            <p className="-mt-2 mb-3 text-xs leading-relaxed text-ink-3">
              가족 이름이나 다른 통장으로 들어온 헌금을 찾아 이 교인 앞으로 전부 가져오거나 일부만 나눠 옵니다.
              {!find && " 지금은 이름이 비슷한 무명 헌금을 보여 줍니다."}
            </p>
            <form method="get" className="flex items-center gap-2 rounded-xl border border-line px-3">
              <IconSearch width={16} height={16} className="shrink-0 text-ink-3" />
              <input type="hidden" name="year" value={year} />
              <input type="hidden" name="back" value={back} />
              <input
                name="find"
                type="search"
                defaultValue={find}
                placeholder="적힌 이름, 교인 이름, 메모, 금액으로 찾기"
                className="min-w-0 flex-1 bg-transparent py-2.5 text-[16px] text-ink outline-none placeholder:text-ink-3"
                enterKeyHint="search"
              />
            </form>
          </div>
          {candidates.length === 0 ? (
            <div className="px-5 pb-6">
              <EmptyState title="가져올 입금을 찾지 못했습니다" description="위 칸에 통장에 찍힌 이름이나 금액을 넣어 찾아보세요." />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {candidates.map((o) =>
                line(
                  o,
                  <>
                    <form action={assignOfferingTo.bind(null, o.id, memberId, here)}>
                      <SubmitButton className="btn btn-primary btn-sm" pendingLabel="가져오는 중…">
                        전부 가져오기
                      </SubmitButton>
                    </form>
                    <Link href={withBack(`/finance/offerings/${o.id}/split?to=${memberId}`, here)} className="btn btn-ghost btn-sm">
                      일부만 나누기
                    </Link>
                  </>,
                  o.member ? `지금 ${o.member.name}` : "무명",
                ),
              )}
            </ul>
          )}
        </Card>
      )}
    </GiverPickerProvider>
  );
}

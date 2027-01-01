import Link from "next/link";
import { requireFinance } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getGiverSummary } from "@/lib/giver-summary";
import { won } from "@/lib/format";
import { Badge, Card, EmptyState, PageHeader, StatCard, TableWrap } from "@/components/ui";
import { YearSelect } from "@/components/year-select";
import { IconSearch, IconUsers } from "@/components/icons";

export const metadata = { title: "헌금자별 결산" };

export default async function GiversPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; q?: string }>;
}) {
  const staff = await requireFinance();
  const sp = await searchParams;

  const now = new Date();
  const year = Number(sp.year) || now.getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => now.getFullYear() - i);
  const q = (sp.q ?? "").trim();

  const [summary, receipts] = await Promise.all([
    getGiverSummary(staff.churchId, year),
    prisma.donationReceipt.findMany({
      where: { churchId: staff.churchId, year, status: { in: ["ISSUED", "REQUESTED"] } },
      select: { memberId: true, status: true },
    }),
  ]);
  const receiptOf = new Map(receipts.map((r) => [r.memberId, r.status]));
  const needReceipt = summary.rows.filter((r) => r.deductible > 0 && receiptOf.get(r.memberId) !== "ISSUED").length;
  const rows = q
    ? summary.rows.filter(
        (r) => r.name.includes(q) || r.code.includes(q) || (r.districtName?.includes(q) ?? false),
      )
    : summary.rows;
  const here = `/finance/givers?year=${year}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  const detail = (id: string) => `/finance/givers/${id}?year=${year}&back=${encodeURIComponent(here)}`;

  return (
    <>
      <PageHeader
        title="헌금자별 결산"
        description={`${year}년에 누가 얼마를 드렸는지 봅니다. 이름을 누르면 내역을 고치거나 다른 입금을 나눠 줄 수 있습니다.`}
        back={{ href: "/finance", label: "회계" }}
        actions={
          <>
            <YearSelect year={year} years={years} basePath="/finance/givers" />
            <a href={`/finance/givers/export?year=${year}`} className="btn btn-primary">
              엑셀로 내보내기
            </a>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label={`${year}년 헌금 합계`} value={won(summary.total)} tone="income" />
        <StatCard label="헌금하신 교인" value={`${summary.rows.length}명`} />
        <StatCard
          label="교인과 잇지 않은 헌금"
          value={won(summary.unassigned.total)}
          sub={`${summary.unassigned.count}건`}
          tone={summary.unassigned.count > 0 ? "expense" : "default"}
        />
      </div>

      {summary.unassigned.count > 0 && (
        <Link
          href={detail("none")}
          className="mb-5 flex items-center justify-between gap-3 rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn"
        >
          <span>
            <span className="font-semibold">
              누구의 헌금인지 정하지 않은 입금 {summary.unassigned.count}건 ({won(summary.unassigned.total)})
            </span>
            <span className="mt-0.5 block text-xs opacity-80">
              눌러서 교인에게 넘기거나 여러 사람에게 나눠 주세요. 정해야 기부금영수증에 들어갑니다.
            </span>
          </span>
          <span aria-hidden>→</span>
        </Link>
      )}

      {year < now.getFullYear() && needReceipt > 0 && (
        <Link
          href={`/receipts?year=${year}`}
          className="mb-5 flex items-center justify-between gap-3 rounded-xl bg-primary-soft px-4 py-3 text-sm text-primary-soft-ink"
        >
          <span>
            <span className="font-semibold">{year}년 기부금영수증을 받지 않은 분 {needReceipt}명</span>
            <span className="mt-0.5 block text-xs opacity-80">눌러서 한꺼번에 발급하거나 신청 안내 알림을 보내세요.</span>
          </span>
          <span aria-hidden>→</span>
        </Link>
      )}

      <form method="get" className="card mb-5 flex items-center gap-2 p-2 pl-3">
        <IconSearch width={18} height={18} className="shrink-0 text-ink-3" />
        <input type="hidden" name="year" value={year} />
        <input
          name="q"
          type="search"
          defaultValue={q}
          placeholder="이름, 교적번호, 구역으로 찾기"
          className="min-w-0 flex-1 bg-transparent py-2 text-[16px] text-ink outline-none placeholder:text-ink-3"
          enterKeyHint="search"
        />
      </form>

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconUsers />}
            title={q ? "찾는 교인이 없습니다" : `${year}년에 교인과 이은 헌금이 없습니다`}
            description={q ? "다른 이름으로 찾아보세요." : "헌금을 입력할 때 교인을 고르면 여기에 모입니다."}
          />
        </Card>
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th className="w-10 text-right">#</th>
                <th>이름</th>
                <th className="text-right">건수</th>
                <th className="text-right">합계</th>
                <th className="hidden text-right sm:table-cell">영수증 대상</th>
                <th className="text-center">영수증</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.memberId}>
                  <td className="tnum text-right text-ink-3">{summary.rows.indexOf(r) + 1}</td>
                  <td>
                    <Link href={detail(r.memberId)} className="font-semibold text-ink hover:text-primary">
                      {r.name}
                    </Link>
                    <span className="block text-xs text-ink-3">
                      {[r.position, r.districtName].filter(Boolean).join(" · ") || r.code}
                    </span>
                  </td>
                  <td className="tnum text-right text-ink-2">{r.count}</td>
                  <td className="tnum whitespace-nowrap text-right font-semibold text-ink">{won(r.total)}</td>
                  <td className="tnum hidden whitespace-nowrap text-right text-ink-2 sm:table-cell">
                    {won(r.deductible)}
                  </td>
                  <td className="text-center">
                    {receiptOf.get(r.memberId) === "ISSUED" ? (
                      <Badge tone="income">발급</Badge>
                    ) : receiptOf.get(r.memberId) === "REQUESTED" ? (
                      <Badge tone="warn">신청</Badge>
                    ) : (
                      <span className="text-xs text-ink-3">-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      <p className="mt-6 text-center text-xs leading-relaxed text-ink-3">
        헌금은 대표 헌금자 앞으로 셉니다. 함께 드린 헌금을 사람마다 나누려면 그 헌금을 열어 &apos;금액 나누기&apos;를 쓰세요.
      </p>
    </>
  );
}

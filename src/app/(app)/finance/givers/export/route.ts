import * as XLSX from "xlsx";
import { requireFinance } from "@/lib/auth";
import { getChurch } from "@/lib/church";
import { yearRange } from "@/lib/finance";
import { getGiverSummary } from "@/lib/giver-summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { ymdDash } from "@/lib/format";

/**
 * 헌금자별 결산을 엑셀 파일로 내려준다.
 *  - 첫 시트: 교인마다 건수·합계·기부금영수증 대상·헌금 항목별 금액
 *  - 둘째 시트: 한 건 한 건 상세 내역
 * 헌금 내역은 민감한 자료라 회계 권한이 있는 사람만 받을 수 있다.
 */
export async function GET(req: Request) {
  const staff = await requireFinance();
  const url = new URL(req.url);
  const now = new Date();
  const year = Number(url.searchParams.get("year")) || now.getFullYear();

  const [church, summary, offerings] = await Promise.all([
    getChurch(staff.churchId),
    getGiverSummary(staff.churchId, year),
    prisma.offering.findMany({
      where: { churchId: staff.churchId, date: yearRange(year) },
      select: {
        date: true,
        amount: true,
        method: true,
        donorName: true,
        note: true,
        account: { select: { name: true, deductible: true } },
        member: { select: { name: true, code: true } },
        coGivers: { select: { member: { select: { name: true } } } },
      },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    }),
  ]);

  // 1) 헌금자별 합계
  const head = ["순위", "이름", "교적번호", "직분", "구역", "건수", "합계", "기부금영수증 대상", ...summary.accounts];
  const rows: (string | number)[][] = summary.rows.map((r, i) => [
    i + 1,
    r.name,
    r.code,
    r.position ?? "",
    r.districtName ?? "",
    r.count,
    r.total,
    r.deductible,
    ...summary.accounts.map((a) => r.byAccount[a] ?? 0),
  ]);
  if (summary.unassigned.count > 0) {
    rows.push(["", "교인과 잇지 않은 헌금", "", "", "", summary.unassigned.count, summary.unassigned.total, "", ...summary.accounts.map(() => "")]);
  }
  const count = summary.rows.reduce((s, r) => s + r.count, 0) + summary.unassigned.count;
  rows.push([
    "",
    "합계",
    "",
    "",
    "",
    count,
    summary.total,
    summary.rows.reduce((s, r) => s + r.deductible, 0),
    ...summary.accounts.map((a) => summary.rows.reduce((s, r) => s + (r.byAccount[a] ?? 0), 0)),
  ]);
  const sheet1 = XLSX.utils.aoa_to_sheet([[`${church.name} ${year}년 헌금자별 결산`], [], head, ...rows]);
  sheet1["!cols"] = [6, 14, 10, 8, 10, 6, 14, 16, ...summary.accounts.map(() => 12)].map((wch) => ({ wch }));
  money(sheet1, 3, rows.length, [6, 7, ...summary.accounts.map((_, i) => 8 + i)]);

  // 2) 상세 내역 (헌금자 이름 순, 같은 사람은 날짜 순)
  const detail = [...offerings].sort(
    (a, b) =>
      (a.member?.name ?? "\uffff").localeCompare(b.member?.name ?? "\uffff", "ko") || a.date.getTime() - b.date.getTime(),
  );
  const head2 = ["날짜", "헌금자", "교적번호", "함께 드린 교인", "헌금 항목", "금액", "영수증 대상", "방법", "적힌 이름", "메모"];
  const rows2 = detail.map((o) => [
    ymdDash(o.date),
    o.member?.name ?? "(교인 미지정)",
    o.member?.code ?? "",
    o.coGivers.map((g) => g.member.name).join(", "),
    o.account.name,
    o.amount,
    o.account.deductible ? "예" : "아니오",
    PAYMENT_METHODS[o.method as PaymentMethod] ?? o.method,
    o.donorName ?? "",
    o.note ?? "",
  ]);
  const sheet2 = XLSX.utils.aoa_to_sheet([head2, ...rows2]);
  sheet2["!cols"] = [12, 12, 10, 16, 12, 12, 10, 10, 14, 30].map((wch) => ({ wch }));
  money(sheet2, 1, rows2.length, [5]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet1, "헌금자별 합계");
  XLSX.utils.book_append_sheet(wb, sheet2, "상세 내역");
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  const fileName = `${church.name}_${year}년_헌금자별결산.xlsx`;
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="giving-${year}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "private, no-store",
    },
  });
}

/** 금액 칸에 천 단위 쉼표 서식을 붙인다. */
function money(ws: XLSX.WorkSheet, firstRow: number, count: number, cols: number[]) {
  for (let r = firstRow; r < firstRow + count; r++) {
    for (const c of cols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === "number") cell.z = "#,##0";
    }
  }
}


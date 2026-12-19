import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Image, ScanLine, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { baht, thDate } from "@/lib/dorm";
import { units } from "@/lib/billing";
import { readSlipWithAIFn } from "@/lib/slip-reader.functions";
import { notifyLine } from "@/lib/line-notifications";
import { meQuery } from "@/lib/dorm";

export const Route = createFileRoute("/_authenticated/payments")({
  head: () => ({ meta: [
    { title: "ตรวจสอบการชำระเงิน — หอพักแม่ปะ 409" },
    { name: "description", content: "ตรวจสอบสลิปและยืนยันการชำระเงินของผู้เช่า" },
    { property: "og:title", content: "ตรวจสอบการชำระเงิน — หอพักแม่ปะ 409" },
    { property: "og:description", content: "ตรวจสอบสลิปและยืนยันการชำระเงินของหอพักแม่ปะ 409" },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: PaymentsPage,
});

export const payStatus: Record<string, { label: string; v: "default" | "secondary" | "destructive" }> = {
  pending: { label: "รอตรวจสอบ", v: "secondary" },
  approved: { label: "ยืนยันแล้ว", v: "default" },
  rejected: { label: "ไม่ผ่าน", v: "destructive" },
  cancelled: { label: "ยกเลิกโดยผู้เช่า", v: "secondary" },
};

type AiRead = {
  loading: boolean;
  amount?: number | null;
  paid_on?: string | null;
  bank?: string | null;
  error?: string;
};

function PaymentsPage() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const canDelete = me?.role === "owner" || me?.role === "staff";
  const [ai, setAi] = useState<Record<string, AiRead>>({});
  const { data: list = [] } = useQuery({
    queryKey: ["payments"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("payments").select("*, bills(id, bill_month, total, receipt_no, rent, water_prev, water_curr, electric_prev, electric_curr, water_rate, electric_rate, other_fee, other_note, rooms(room_number))")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  async function readAi(p: (typeof list)[number]) {
    setAi((s) => ({ ...s, [p.id]: { loading: true } }));
    const res = await readSlipWithAIFn({ data: { paymentId: p.id } });
    setAi((s) => ({
      ...s,
      [p.id]: res.ok
        ? { loading: false, amount: res.ai_amount, paid_on: res.ai_paid_on, bank: res.ai_bank }
        : { loading: false, error: res.error },
    }));
    qc.invalidateQueries({ queryKey: ["payments"] });
  }

  async function viewSlip(path: string) {
    const { data, error } = await supabase.storage.from("slips").createSignedUrl(path, 300);
    if (error) { toast.error(error.message); return; }
    window.open(data.signedUrl, "_blank");
  }

  async function deletePayment(p: (typeof list)[number]) {
    const confirmed = window.confirm(
      `ยืนยันลบรายการชำระเงินห้อง ${p.bills?.rooms?.room_number ?? "-"} จำนวน ${baht(p.amount)}?\\n\\nระบบจะลบรายการนี้และไฟล์สลิปที่เกี่ยวข้อง โดยไม่ลบข้อมูลห้อง ผู้เช่า หรือบิล`,
    );
    if (!confirmed) return;

    const { error } = await supabase.from("payments").delete().eq("id", p.id);
    if (error) { toast.error(`ลบรายการไม่สำเร็จ: ${error.message}`); return; }

    let slipWarning = "";
    if (p.slip_path) {
      const { error: storageError } = await supabase.storage.from("slips").remove([p.slip_path]);
      if (storageError) slipWarning = ` ลบรายการแล้ว แต่ลบไฟล์สลิปไม่สำเร็จ: ${storageError.message}`;
    }

    if (p.status === "approved") {
      const { data: remaining, error: remainingError } = await supabase
        .from("payments").select("id").eq("bill_id", p.bill_id).eq("status", "approved").limit(1);
      if (!remainingError && (remaining ?? []).length === 0) {
        const { error: billError } = await supabase.from("bills")
          .update({ status: "unpaid", paid_at: null }).eq("id", p.bill_id);
        if (billError) slipWarning += ` แต่ปรับสถานะบิลกลับเป็นค้างชำระไม่สำเร็จ: ${billError.message}`;
      }
    }

    toast.success(`ลบรายการชำระเงินแล้ว${slipWarning}`);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["payments"] }),
      qc.invalidateQueries({ queryKey: ["bills"] }),
      qc.invalidateQueries({ queryKey: ["dashboard"] }),
      qc.invalidateQueries({ queryKey: ["reports"] }),
    ]);
  }

  async function review(p: (typeof list)[number], ok: boolean) {
    const { error } = await supabase.from("payments")
      .update({ status: ok ? "approved" : "rejected", reviewed_at: new Date().toISOString() }).eq("id", p.id);
    if (error) { toast.error(error.message); return; }
    if (ok && p.bills) {
      const { error: e2 } = await supabase.rpc("mark_bill_paid", { _bill_id: p.bills.id });
      if (e2) { toast.error(e2.message); return; }
    }
    const notice = await notifyLine("payment_reviewed", ok ? "ยืนยันการชำระเงินแล้ว" : "ไม่อนุมัติการชำระเงิน", `ห้อง ${p.bills?.rooms?.room_number ?? "ไม่ระบุ"} · ยอด ${baht(p.amount)}${ok ? "" : " · กรุณาติดต่อผู้ดูแลหากต้องการทราบเหตุผล"}`, p.tenant_user_id);
    toast.success(ok ? "ยืนยันการชำระแล้ว" : "ปฏิเสธรายการแล้ว");
    if (!notice.ok) toast.warning(`บันทึกผลแล้ว แต่ส่ง LINE ไม่สำเร็จ: ${notice.message}`);
    qc.invalidateQueries({ queryKey: ["payments"] });
    qc.invalidateQueries({ queryKey: ["bills"] });
  }

  return (
    <>
      <PageHeader title="ตรวจสอบการชำระเงิน" sub={`รอตรวจสอบ ${list.filter((p) => p.status === "pending").length} รายการ`} />
      <div className="space-y-3">
        {list.length === 0 && <p className="rounded-xl border border-dashed p-10 text-center text-muted-foreground">ยังไม่มีการแจ้งชำระ</p>}
        {list.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <div>
              <p className="font-semibold">
                ห้อง {p.bills?.rooms?.room_number} · {p.bills && new Date(p.bills.bill_month).toLocaleDateString("th-TH", { month: "long", year: "numeric" })}
              </p>
              <p className="text-sm text-muted-foreground">
                โอน {baht(p.amount)} (ยอดบิล {baht(p.bills?.total)}) · วันที่ {thDate(p.paid_on)}
              </p>
              {p.bills && (
                <p className="text-xs text-muted-foreground">
                  ค่าเช่า {baht(p.bills.rent)} · ค่าน้ำ {units(p.bills.water_prev, p.bills.water_curr)} หน่วย ({baht(units(p.bills.water_prev, p.bills.water_curr) * p.bills.water_rate)}) · ค่าไฟ {units(p.bills.electric_prev, p.bills.electric_curr)} หน่วย ({baht(units(p.bills.electric_prev, p.bills.electric_curr) * p.bills.electric_rate)})
                  {Number(p.bills.other_fee) > 0 ? ` · ค่าอื่นๆ${p.bills.other_note ? ` (${p.bills.other_note})` : ""} ${baht(p.bills.other_fee)}` : ""}
                </p>
              )}
              {p.note && <p className="text-sm">{p.note}</p>}
              {(() => {
                const cur = ai[p.id];
                if (!cur) return null;
                return (
                <div className="mt-2 space-y-0.5 rounded-lg border bg-muted/30 p-2.5 text-sm">
                  {cur.loading ? (
                    <p className="text-muted-foreground">AI กำลังอ่านสลิป...</p>
                  ) : cur.error ? (
                    <p className="text-destructive">{cur.error}</p>
                  ) : (() => {
                    const amt = cur.amount ?? null;
                    const aiDate = cur.paid_on ?? null;
                    const amountOk = amt != null && p.bills != null && Math.abs(amt - Number(p.bills.total)) < 1;
                    const dateOk = aiDate != null && p.paid_on != null && aiDate === p.paid_on;
                    return (
                      <>
                        <p className="font-medium">ผลอ่านสลิปด้วย AI{cur.bank ? ` · ${cur.bank}` : ""}</p>
                        <p className={amountOk ? "text-muted-foreground" : "font-medium text-destructive"}>
                          ยอดที่โอน {amt != null ? baht(amt) : "อ่านไม่ออก"}
                          {p.bills ? ` (ยอดบิล ${baht(p.bills.total)})` : ""}
                          {p.bills && amt != null && !amountOk ? " — ไม่ตรงกับยอดบิล กรุณาตรวจสอบ" : ""}
                        </p>
                        <p className={dateOk ? "text-muted-foreground" : aiDate == null || p.paid_on == null ? "text-muted-foreground" : "font-medium text-destructive"}>
                          วันที่โอนตามสลิป {aiDate ? thDate(aiDate) : "อ่านไม่ออก"}
                          {p.paid_on ? ` (วันที่แจ้ง ${thDate(p.paid_on)})` : ""}
                          {!dateOk && aiDate != null && p.paid_on != null ? " — ไม่ตรงกับที่แจ้ง กรุณาตรวจสอบ" : ""}
                        </p>
                        <p className="text-xs text-muted-foreground">ตรวจสอบด้วยตนเองก่อนกดยืนยัน ผล AI ไม่เปลี่ยนสถานะการชำระโดยอัตโนมัติ</p>
                      </>
                    );
                  })()}
                </div>
                );
              })()}
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={payStatus[p.status]?.v}>{payStatus[p.status]?.label}</Badge>
              {p.slip_path && <Button size="sm" variant="outline" onClick={() => viewSlip(p.slip_path!)}><Image /> สลิป</Button>}
              {p.slip_path && <Button size="sm" variant="outline" onClick={() => readAi(p)}><ScanLine /> อ่านสลิป (AI)</Button>}
              {canDelete && (
                <Button size="sm" variant="destructive" onClick={() => deletePayment(p)}>
                  <Trash2 /> ลบรายการ
                </Button>
              )}}
              {p.status === "pending" && (
                <>
                  <Button size="sm" onClick={() => review(p, true)}><Check /> ยืนยัน</Button>
                  <Button size="sm" variant="ghost" onClick={() => review(p, false)}><X /> ปฏิเสธ</Button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

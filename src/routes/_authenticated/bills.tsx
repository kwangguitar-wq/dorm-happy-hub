import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus, Printer, ReceiptText, Settings2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { baht, DORM_NAME, roomsQuery } from "@/lib/dorm";
import { billTotal, units } from "@/lib/billing";
import { printInvoice } from "@/lib/invoice";
import { Field } from "./rooms";
import { notifyLine } from "@/lib/line-notifications";

export const Route = createFileRoute("/_authenticated/bills")({
  head: () => ({ meta: [
    { title: "มิเตอร์และบิล — หอพักแม่ปะ 409" },
    { name: "description", content: "บันทึกมิเตอร์และจัดการบิลค่าเช่า ค่าน้ำ และค่าไฟ" },
    { property: "og:title", content: "มิเตอร์และบิล — หอพักแม่ปะ 409" },
    { property: "og:description", content: "บันทึกมิเตอร์และจัดการบิลของหอพักแม่ปะ 409" },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: BillsPage,
});

const thisMonth = () => new Date().toISOString().slice(0, 7);

function BillsPage() {
  const qc = useQueryClient();
  const { data: rooms = [] } = useQuery(roomsQuery);
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: async () => (await supabase.from("settings").select("*").eq("id", 1).maybeSingle()).data,
  });
  const { data: bills = [] } = useQuery({
    queryKey: ["bills"],
    queryFn: async () => {
      const { data, error } = await supabase.from("bills").select("*, rooms(room_number), rentals(tenant_name, phone, email)").is("deleted_at", null).order("bill_month", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const [open, setOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [billToDelete, setBillToDelete] = useState<(typeof bills)[number] | null>(null);
  const [deletingBill, setDeletingBill] = useState(false);

  const lastBill = bills.find((b) => b.room_id === roomId);
  const room = rooms.find((r) => r.id === roomId);
  const { data: activeRental } = useQuery({
    queryKey: ["active-rental", roomId],
    enabled: !!roomId,
    queryFn: async () =>
      (await supabase.from("rentals").select("rate").eq("room_id", roomId).eq("status", "active")
        .eq("rental_type", "monthly").maybeSingle()).data,
  });
  const defaultRent = activeRental?.rate ?? room?.monthly_rate ?? 0;

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const { data: rental } = await supabase
      .from("rentals").select("id, tenant_user_id, rate").eq("room_id", roomId).eq("status", "active")
      .eq("rental_type", "monthly").maybeSingle();
    const billMonth = `${f.get("month")}-01`;
    const due = new Date(`${billMonth}T12:00:00`);
    due.setDate(Number(settings?.due_day ?? 5));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (due <= today) due.setMonth(due.getMonth() + 1);
    const dueDate = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
    const billNo = `INV-${String(f.get("month")).replace("-", "")}-${String(room?.room_number ?? roomId.slice(0, 6)).replace(/[^a-zA-Z0-9ก-๙-]/g, "")}`;
    const row = {
      room_id: roomId,
      bill_no: billNo,
      due_date: dueDate,
      rental_id: rental?.id ?? null,
      tenant_user_id: rental?.tenant_user_id ?? null,
      bill_month: billMonth,
      water_prev: Number(f.get("water_prev")),
      water_curr: Number(f.get("water_curr")),
      electric_prev: Number(f.get("electric_prev")),
      electric_curr: Number(f.get("electric_curr")),
      water_rate: Number(settings?.water_rate ?? 0),
      electric_rate: Number(settings?.electric_rate ?? 0),
      rent: Number(f.get("rent")),
      other_fee: Number(f.get("other_fee") || 0),
      other_note: String(f.get("other_note") || "") || null,
    };
    const { error } = await supabase.from("bills").insert({ ...row, total: billTotal(row) });
    if (error) { toast.error(error.message.includes("duplicate") ? "ห้องนี้มีบิลเดือนนี้แล้ว" : error.message); return; }
    const notice = await notifyLine("bill_created", "มีการสร้างบิลใหม่", `ห้อง ${room?.room_number ?? "ไม่ระบุ"} · เดือน ${String(f.get("month"))} · ยอด ${baht(billTotal(row))}`, rental?.tenant_user_id);
    toast.success("สร้างบิลแล้ว");
    if (!notice.ok) toast.warning(`บันทึกบิลแล้ว แต่ส่ง LINE ไม่สำเร็จ: ${notice.message}`);
    setOpen(false);
    qc.invalidateQueries({ queryKey: ["bills"] });
  }

  async function saveRates(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    let paymentQrUrl = settings?.payment_qr_url ?? "";
    if (qrFile) {
      if (!qrFile.type.startsWith("image/")) { toast.error("กรุณาเลือกไฟล์รูปภาพเท่านั้น"); return; }
      if (qrFile.size > 5 * 1024 * 1024) { toast.error("ไฟล์ QR Code ต้องมีขนาดไม่เกิน 5 MB"); return; }
      const extension = qrFile.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
      const filePath = `payment-qr/${Date.now()}-${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await supabase.storage.from("dorm-assets").upload(filePath, qrFile, {
        contentType: qrFile.type, cacheControl: "3600", upsert: false,
      });
      if (uploadError) { toast.error(`อัปโหลด QR Code ไม่สำเร็จ: ${uploadError.message}`); return; }
      paymentQrUrl = supabase.storage.from("dorm-assets").getPublicUrl(filePath).data.publicUrl;
    }
    const { error } = await supabase.from("settings").upsert({
      id: 1, water_rate: Number(f.get("water_rate")), electric_rate: Number(f.get("electric_rate")),
      dorm_name: String(f.get("dorm_name") || ""), dorm_address: String(f.get("dorm_address") || ""),
      dorm_phone: String(f.get("dorm_phone") || ""), dorm_email: String(f.get("dorm_email") || ""),
      due_day: Number(f.get("due_day") || 5), late_fee_note: String(f.get("late_fee_note") || ""),
      bank_name: String(f.get("bank_name") || ""), bank_account_name: String(f.get("bank_account_name") || ""),
      bank_account_number: String(f.get("bank_account_number") || ""), promptpay_id: String(f.get("promptpay_id") || ""),
      payment_note: String(f.get("payment_note") || ""), payment_qr_url: paymentQrUrl,
    });
    if (error) { toast.error(error.message); return; }
    toast.success("บันทึกการตั้งค่าใบแจ้งหนี้แล้ว");
    setRateOpen(false);
    qc.invalidateQueries({ queryKey: ["settings"] });
  }

  async function deleteBill() {
    if (!billToDelete || deletingBill) return;
    setDeletingBill(true);
    const { data: payments, error: paymentReadError } = await supabase
      .from("payments").select("slip_path").eq("bill_id", billToDelete.id);
    if (paymentReadError) {
      setDeletingBill(false);
      toast.error(`อ่านประวัติการชำระเงินไม่สำเร็จ: ${paymentReadError.message}`);
      return;
    }
    const slipPaths = (payments ?? []).map((p) => p.slip_path).filter((p): p is string => Boolean(p));
    const { error } = await supabase.rpc("soft_delete_bill", { _bill_id: billToDelete.id });
    if (error) {
      setDeletingBill(false);
      toast.error(`ลบบิลไม่สำเร็จ: ${error.message}`);
      return;
    }
    setBillToDelete(null);
    qc.invalidateQueries({ queryKey: ["bills"] });
    if (slipPaths.length) {
      const { error: storageError } = await supabase.storage.from("slips").remove(slipPaths);
      if (storageError) toast.warning(`ลบบิลและประวัติแล้ว แต่ลบไฟล์สลิปไม่สำเร็จ: ${storageError.message}`);
      else toast.success("ลบบิล ประวัติการชำระเงิน และไฟล์สลิปแล้ว");
    } else toast.success("ลบบิลและประวัติการชำระเงินแล้ว");
    setDeletingBill(false);
  }

  async function togglePaid(b: (typeof bills)[number]) {
    if (b.status === "paid") {
      await supabase.from("bills").update({ status: "unpaid", paid_at: null }).eq("id", b.id);
    } else {
      const { error } = await supabase.rpc("mark_bill_paid", { _bill_id: b.id });
      if (error) { toast.error(error.message); return; }
    }
    qc.invalidateQueries({ queryKey: ["bills"] });
  }

  function printReceipt(b: (typeof bills)[number]) {
    const wUnits = units(b.water_prev, b.water_curr);
    const eUnits = units(b.electric_prev, b.electric_curr);
    const row = (label: string, val: string) =>
      `<tr><td style="padding:6px 0">${label}</td><td style="text-align:right;padding:6px 0">${val}</td></tr>`;
    const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>ใบเสร็จ ${b.receipt_no}</title>
<style>body{font-family:'Sarabun',Tahoma,sans-serif;max-width:640px;margin:24px auto;color:#111;padding:0 16px}
table{width:100%;border-collapse:collapse} .line td{border-top:1px solid #ddd}
h1{font-size:22px;margin:0} .muted{color:#666;font-size:13px}
.total td{font-size:18px;font-weight:700;border-top:2px solid #111}</style></head><body>
<h1>ใบเสร็จรับเงิน</h1>
<div class="muted">${DORM_NAME}</div>
<p class="muted">เลขที่ ${b.receipt_no ?? "-"} · วันที่ชำระ ${b.paid_at ? new Date(b.paid_at).toLocaleDateString("th-TH", { dateStyle: "long" }) : "-"}<br>
ห้อง ${b.rooms?.room_number ?? ""} · ประจำเดือน ${new Date(b.bill_month).toLocaleDateString("th-TH", { month: "long", year: "numeric" })}</p>
<table>
${row(`ค่าเช่าห้อง`, baht(b.rent))}
${row(`ค่าน้ำ ${wUnits} หน่วย × ${baht(b.water_rate)}`, baht(wUnits * b.water_rate))}
${row(`ค่าไฟ ${eUnits} หน่วย × ${baht(b.electric_rate)}`, baht(eUnits * b.electric_rate))}
${b.other_fee ? row(`ค่าอื่นๆ${b.other_note ? ` (${b.other_note})` : ""}`, baht(b.other_fee)) : ""}
<tr class="total line"><td style="padding:10px 0">รวมทั้งสิ้น</td><td style="text-align:right;padding:10px 0">${baht(b.total)}</td></tr>
</table>
<p class="muted" style="margin-top:32px">ลงชื่อผู้รับเงิน ______________________</p>
<script>window.print()</script></body></html>`;
    const win = window.open("", "_blank", "width=720,height=800");
    if (win) { win.document.write(html); win.document.close(); }
  }

  return (
    <>
      <PageHeader
        title="มิเตอร์และบิล"
        sub={`ค่าน้ำ ${baht(settings?.water_rate)}/หน่วย · ค่าไฟ ${baht(settings?.electric_rate)}/หน่วย`}
        action={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setRateOpen(true)}><Settings2 /> อัตราต่อหน่วย</Button>
            <Button onClick={() => { setRoomId(rooms[0]?.id ?? ""); setOpen(true); }}><Plus /> จดมิเตอร์/สร้างบิล</Button>
          </div>
        }
      />
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-3">เดือน</th><th className="p-3">ห้อง</th><th className="p-3">น้ำ (หน่วย)</th>
              <th className="p-3">ไฟ (หน่วย)</th><th className="p-3">ค่าเช่า</th><th className="p-3">รวม</th><th className="p-3">สถานะ</th>
            </tr>
          </thead>
          <tbody>
            {bills.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">ยังไม่มีบิล</td></tr>}
            {bills.map((b) => (
              <tr key={b.id} className="border-t">
                <td className="p-3">{new Date(b.bill_month).toLocaleDateString("th-TH", { month: "short", year: "numeric" })}</td>
                <td className="p-3">{b.rooms?.room_number}</td>
                <td className="p-3">{units(b.water_prev, b.water_curr)}</td>
                <td className="p-3">{units(b.electric_prev, b.electric_curr)}</td>
                <td className="p-3">{baht(b.rent)}</td>
                <td className="p-3 font-semibold">{baht(b.total)}</td>
                <td className="p-3">
                  <div className="flex items-center gap-2">
                    <button onClick={() => togglePaid(b)}>
                      <Badge variant={b.status === "paid" ? "default" : "secondary"}>{b.status === "paid" ? "ชำระแล้ว" : "ค้างชำระ"}</Badge>
                    </button>
                    {b.status === "paid" && (
                      <Button variant="ghost" size="sm" onClick={() => printReceipt(b)} title={`ใบเสร็จ ${b.receipt_no ?? ""}`}>
                        <ReceiptText /> {b.receipt_no}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => printInvoice(b, settings ?? undefined)} title="พิมพ์ใบแจ้งหนี้ใหม่ด้วยข้อมูลช่องทางชำระเงินปัจจุบัน">
                      <Printer /> ใบแจ้งหนี้
                    </Button>
                    {(
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setBillToDelete(b)}
                        title="ลบบิล (เฉพาะเจ้าของ)"
                        className="text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" /> ลบ
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>จดมิเตอร์และสร้างบิล</DialogTitle></DialogHeader>
          <form key={roomId} onSubmit={create} className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1.5">
              <label className="text-sm font-medium">ห้อง</label>
              <select value={roomId} onChange={(e) => setRoomId(e.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                {rooms.map((r) => <option key={r.id} value={r.id}>ห้อง {r.room_number}</option>)}
              </select>
            </div>
            <Field label="เดือน" name="month" type="month" defaultValue={thisMonth()} required />
            <Field label="ค่าเช่า" name="rent" type="number" defaultValue={room?.monthly_rate ?? 0} />
            <div className="col-span-2 grid grid-cols-2 gap-3">
              <Field label="ค่าอื่นๆ (บาท)" name="other_fee" type="number" step="any" defaultValue={0} />
              <Field label="รายละเอียดค่าอื่นๆ" name="other_note" defaultValue="" />
            </div>
            <Field label="มิเตอร์น้ำ ครั้งก่อน" name="water_prev" type="number" step="any" defaultValue={lastBill?.water_curr ?? 0} />
            <Field label="มิเตอร์น้ำ ครั้งนี้" name="water_curr" type="number" step="any" required />
            <Field label="มิเตอร์ไฟ ครั้งก่อน" name="electric_prev" type="number" step="any" defaultValue={lastBill?.electric_curr ?? 0} />
            <Field label="มิเตอร์ไฟ ครั้งนี้" name="electric_curr" type="number" step="any" required />
            <Button type="submit" className="col-span-2">สร้างบิล</Button>
          </form>
        </DialogContent>
      </Dialog>

 
      <Dialog open={!!billToDelete} onOpenChange={(value) => { if (!value && !deletingBill) setBillToDelete(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>ยืนยันการลบบิล</DialogTitle></DialogHeader>
          {billToDelete && (
            <div className="space-y-3 text-sm">
              <p>คุณต้องการลบบิลรายการนี้ใช่หรือไม่?</p>
              <div className="rounded-lg border bg-muted/40 p-3">
                <p><span className="text-muted-foreground">ห้อง:</span> <strong>{billToDelete.rooms?.room_number ?? "-"}</strong></p>
                <p><span className="text-muted-foreground">ประจำเดือน:</span> <strong>{new Date(billToDelete.bill_month).toLocaleDateString("th-TH", { month: "long", year: "numeric" })}</strong></p>
                <p><span className="text-muted-foreground">ยอดบิล:</span> <strong>{baht(billToDelete.total)}</strong></p>
                <p><span className="text-muted-foreground">สถานะ:</span> <strong>{billToDelete.status === "paid" ? "ชำระแล้ว" : billToDelete.status === "cancelled" ? "ยกเลิก" : "ค้างชำระ"}</strong></p>
              </div>
              <p className="text-muted-foreground">ระบบจะลบบิล ประวัติการชำระเงิน และไฟล์สลิปที่เกี่ยวข้องอย่างถาวร ไม่สามารถกู้คืนได้</p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={deletingBill} onClick={() => setBillToDelete(null)}>ยกเลิก</Button>
                <Button type="button" variant="destructive" disabled={deletingBill} onClick={deleteBill}>{deletingBill ? "กำลังลบ..." : "ยืนยันลบถาวร"}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={rateOpen} onOpenChange={setRateOpen}>
        <DialogContent className="top-[5dvh] max-h-[90dvh] translate-y-0 overflow-y-auto overscroll-contain sm:top-[50%] sm:max-h-[85vh] sm:translate-y-[-50%]">
          <DialogHeader><DialogTitle>ตั้งค่าบิลและช่องทางชำระเงิน</DialogTitle></DialogHeader>
          <form onSubmit={saveRates} className="grid grid-cols-2 gap-3">
            <Field label="ค่าน้ำ (บาท/หน่วย)" name="water_rate" type="number" step="any" defaultValue={settings?.water_rate ?? 0} />
            <Field label="ค่าไฟ (บาท/หน่วย)" name="electric_rate" type="number" step="any" defaultValue={settings?.electric_rate ?? 0} />
            <div className="col-span-2 border-t pt-3 font-medium">ข้อมูลหอพักบนใบแจ้งหนี้</div>
            <Field label="ชื่อหอพัก" name="dorm_name" defaultValue={settings?.dorm_name ?? DORM_NAME} />
            <Field label="เบอร์ติดต่อ" name="dorm_phone" defaultValue={settings?.dorm_phone ?? ""} />
            <div className="col-span-2"><Field label="ที่อยู่หอพัก" name="dorm_address" defaultValue={settings?.dorm_address ?? ""} /></div>
            <div className="col-span-2"><Field label="อีเมล" name="dorm_email" type="email" defaultValue={settings?.dorm_email ?? ""} /></div>
            <Field label="กำหนดชำระวันที่ (1–28)" name="due_day" type="number" min={1} max={28} defaultValue={settings?.due_day ?? 5} />
            <div className="col-span-2"><Field label="เงื่อนไขค่าปรับ/ชำระล่าช้า" name="late_fee_note" defaultValue={settings?.late_fee_note ?? ""} /></div>
            <div className="col-span-2 border-t pt-3 font-medium">ช่องทางรับชำระเงิน</div>
            <Field label="ธนาคาร" name="bank_name" defaultValue={settings?.bank_name ?? ""} />
            <Field label="ชื่อบัญชี" name="bank_account_name" defaultValue={settings?.bank_account_name ?? ""} />
            <Field label="เลขที่บัญชี" name="bank_account_number" defaultValue={settings?.bank_account_number ?? ""} />
            <Field label="PromptPay ID" name="promptpay_id" defaultValue={settings?.promptpay_id ?? ""} />
            <div className="col-span-2 space-y-2">
              <label className="text-sm font-medium" htmlFor="payment_qr_file">รูป QR Code สำหรับชำระเงิน</label>
              <input id="payment_qr_file" type="file" accept="image/png,image/jpeg,image/webp"
                onChange={(event) => setQrFile(event.target.files?.[0] ?? null)}
                className="block w-full rounded-md border bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5" />
              <p className="text-xs text-muted-foreground">รองรับ PNG, JPG และ WEBP ขนาดไม่เกิน 5 MB</p>
              {qrFile ? <div className="space-y-1"><p className="text-xs text-muted-foreground">ไฟล์ใหม่: {qrFile.name}</p>
                <img src={URL.createObjectURL(qrFile)} alt="ตัวอย่าง QR Code ที่เลือก" className="h-36 w-36 rounded-md border bg-white object-contain p-2" /></div>
                : settings?.payment_qr_url ? <div className="space-y-1"><p className="text-xs text-muted-foreground">รูป QR Code ที่บันทึกไว้</p>
                  <img src={settings.payment_qr_url} alt="QR Code ปัจจุบัน" className="h-36 w-36 rounded-md border bg-white object-contain p-2" /></div> : null}
            </div>
            <div className="col-span-2"><Field label="หมายเหตุการชำระเงิน" name="payment_note" defaultValue={settings?.payment_note ?? ""} /></div>
            <Button type="submit" className="col-span-2">บันทึก</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

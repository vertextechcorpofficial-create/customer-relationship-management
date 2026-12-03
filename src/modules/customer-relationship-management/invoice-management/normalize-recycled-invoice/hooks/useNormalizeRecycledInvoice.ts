import { useState, useCallback } from "react";
import { NormalizeInvoice, InvoiceDetail } from "../types";

const demoInvoices: NormalizeInvoice[] = [
    { invoice_id: -1, invoice_no: "INV-DEMO-001", order_id: "CDO-DEMO-20261203-001", transaction_status: "Not Delivered", invoice_date: "2026-12-03", total_amount: 18450, order_status: "For Invoicing", not_fulfilled_at: "2026-12-03T09:15:00+08:00", is_pending_request: false, customer_code: "DEMO-001", customer_name: "Demo Customer Store", is_demo: true },
    { invoice_id: -2, invoice_no: "INV-DEMO-002", order_id: "CDO-DEMO-20261203-002", transaction_status: "Not Fulfilled", invoice_date: "2026-12-03", total_amount: 9275.5, order_status: "For Invoicing", not_fulfilled_at: "2026-12-03T10:30:00+08:00", is_pending_request: true, customer_code: "DEMO-002", customer_name: "Sample Retail Account", is_demo: true },
];

export function useNormalizeRecycledInvoice() {
    const [invoices, setInvoices] = useState<NormalizeInvoice[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [details, setDetails] = useState<InvoiceDetail[]>([]);
    const [isDetailsLoading, setIsDetailsLoading] = useState(false);

    const fetchInvoices = useCallback(async () => {
        setIsLoading(true);
        setError(null);
        try {
            const res = await fetch("/api/crm/invoice-management/normalize-recycled-invoice");
            if (!res.ok) throw new Error("Failed to fetch invoices");
            const json = await res.json();
            const rows = json.data || [];
            setInvoices(rows.length ? rows : (process.env.NODE_ENV === "development" ? demoInvoices : []));
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Unknown error";
            setError(message);
        } finally {
            setIsLoading(false);
        }
    }, []);

    const fetchInvoiceDetails = useCallback(async (invoiceId: number) => {
        setIsDetailsLoading(true);
        try {
            const res = await fetch(`/api/crm/invoice-management/normalize-recycled-invoice?invoiceId=${invoiceId}`);
            if (!res.ok) throw new Error("Failed to fetch invoice details");
            const json = await res.json();
            setDetails(json.data || []);
        } catch (err: unknown) {
            console.error(err);
        } finally {
            setIsDetailsLoading(false);
        }
    }, []);

    const requestNormalization = useCallback(async (invoiceId: number, invoiceNo: string, orderId: number, remarks: string) => {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 10000);
        try {
            const res = await fetch("/api/crm/invoice-management/normalize-recycled-invoice", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ invoice_id: invoiceId, invoice_no: invoiceNo, order_id: orderId, remarks }),
                signal: controller.signal
            });
            if (!res.ok) throw new Error("Failed to request normalization");
            
            // Optimistic update
            setInvoices(prev => prev.map(inv => inv.invoice_id === invoiceId ? { ...inv, is_pending_request: true } : inv));
            return true;
        } catch (err: unknown) {
            console.error(err);
            return false;
        } finally {
            window.clearTimeout(timeout);
        }
    }, []);

    return {
        invoices,
        isLoading,
        error,
        fetchInvoices,
        details,
        isDetailsLoading,
        fetchInvoiceDetails,
        requestNormalization
    };
}

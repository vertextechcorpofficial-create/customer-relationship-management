import { useState, useCallback, useRef } from "react";
import { toast } from "sonner";
import { siteSalesSummaryProvider } from "../providers/fetchProvider";
import {
    SalesInvoiceHeader,
    SalesInvoiceDetail,
    LinkedDocument,
    Salesman,
    Customer,
    SalesType,
    WorklistFilters,
    SiteSalesSummaryStats
} from "../types";
import { PdfTemplate, pdfTemplateService } from "@/components/pdf-layout-design/services/pdf-template";

interface UseSiteSalesSummaryReturn {
    // State
    worklist: SalesInvoiceHeader[];
    isLoading: boolean;
    isStatsLoading: boolean;
    error: string | null;
    totalCount: number;
    stats: SiteSalesSummaryStats;
    salesmen: Salesman[];
    customers: Customer[];
    hasMoreCustomers: boolean;
    isLoadingMoreCustomers: boolean;
    salesTypes: SalesType[];
    companyData: Record<string, unknown> | null;
    templates: PdfTemplate[];

    // Actions
    fetchWorklist: (params: WorklistFilters) => Promise<void>;
    fetchStats: (params: WorklistFilters) => Promise<void>;
    fetchDetails: (invoiceId: number | string) => Promise<{ details: SalesInvoiceDetail[], linkedDocs: LinkedDocument[] }>;
    fetchUtilityData: () => Promise<void>;
    fetchAllForExport: (params: WorklistFilters) => Promise<SalesInvoiceHeader[]>;
    searchCustomersAction: (search: string) => Promise<void>;
    loadMoreCustomersAction: () => Promise<void>;
}

export const useSiteSalesSummary = (): UseSiteSalesSummaryReturn => {
    const [worklist, setWorklist] = useState<SalesInvoiceHeader[]>([]);
    const [salesmen, setSalesmen] = useState<Salesman[]>([]);
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [hasMoreCustomers, setHasMoreCustomers] = useState<boolean>(false);
    const [isLoadingMoreCustomers, setIsLoadingMoreCustomers] = useState<boolean>(false);
    const customerPageRef = useRef<number>(1);
    const customerSearchRef = useRef<string>("");
    const loadingMoreRef = useRef<boolean>(false);
    const CUSTOMER_PAGE_SIZE = 50;
    const [salesTypes, setSalesTypes] = useState<SalesType[]>([]);
    const [companyData, setCompanyData] = useState<Record<string, unknown> | null>(null);
    const [templates, setTemplates] = useState<PdfTemplate[]>([]);
    const [totalCount, setTotalCount] = useState<number>(0);
    const [stats, setStats] = useState<SiteSalesSummaryStats>({ totalGross: 0, totalReturns: 0, totalCredits: 0, totalDebits: 0, totalBalance: 0 });
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [isStatsLoading, setIsStatsLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    const fetchWorklist = useCallback(async (params: WorklistFilters) => {
        setIsLoading(true);
        setError(null);
        try {
            const data = await siteSalesSummaryProvider.getWorklist(params);
            setWorklist(data?.data || []);
            setTotalCount(data?.metadata?.totalCount || 0);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Failed to fetch worklist";
            setError(message);
        } finally {
            setIsLoading(false);
        }
    }, []);

    const fetchAllForExport = useCallback(async (params: WorklistFilters) => {
        setIsLoading(true);
        try {
            // Using a very high limit to get all filtered records
            const response = await siteSalesSummaryProvider.getWorklist({ ...params, limit: 10000, page: 1 });
            return response?.data || [];
        } catch (err) {
            console.error("Failed to fetch all data for export:", err);
            return [];
        } finally {
            setIsLoading(false);
        }
    }, []);

    const fetchStats = useCallback(async (params: WorklistFilters) => {
        setIsStatsLoading(true);
        try {
            const data = await siteSalesSummaryProvider.getSummaryStats(params);
            setStats(data);
        } catch (err) {
            console.error("Failed to fetch stats:", err);
        } finally {
            setIsStatsLoading(false);
        }
    }, []);

    const fetchDetails = useCallback(async (invoiceId: number | string) => {
        setIsLoading(true);
        try {
            const data = await siteSalesSummaryProvider.getInvoiceDetails(invoiceId.toString());
            return {
                details: data?.details || [],
                linkedDocs: data?.linkedDocs || []
            };
        } catch (err: unknown) {
            console.error("Failed to fetch details:", err);
            throw err;
        } finally {
            setIsLoading(false);
        }
    }, []);

    const fetchUtilityData = useCallback(async () => {
        try {
            // Sequential fetches to reduce concurrent server pressure
            const sm = await siteSalesSummaryProvider.getSalesmen();
            setSalesmen(sm);

            const cs = await siteSalesSummaryProvider.getCustomers("", 1, CUSTOMER_PAGE_SIZE);
            setCustomers(cs);
            customerPageRef.current = 1;
            customerSearchRef.current = "";
            setHasMoreCustomers(cs.length >= CUSTOMER_PAGE_SIZE);

            const st = await siteSalesSummaryProvider.getSalesTypes();
            setSalesTypes(st);

            // Fetch company data for PDF headers
            const compRes = await fetch("/api/pdf/company");
            if (compRes.ok) {
                const result = await compRes.json();
                const company = result.data?.[0] || (Array.isArray(result.data) ? null : result.data);
                setCompanyData(company);
            }

            // Fetch PDF templates
            const tpls = await pdfTemplateService.fetchTemplates();
            setTemplates(tpls);
            if (tpls.length === 0) {
                console.warn("No PDF templates found or API error.");
            }
        } catch (err) {
            console.error("Utility fetch error:", err);
            toast.error("Failed to load some report assets. Please check your connection.");
        }
    }, []);

    const searchCustomersAction = useCallback(async (search: string) => {
        customerSearchRef.current = search;
        customerPageRef.current = 1;
        setIsLoadingMoreCustomers(true);
        try {
            const cs = await siteSalesSummaryProvider.getCustomers(search, 1, CUSTOMER_PAGE_SIZE);
            if (customerSearchRef.current === search) {
                setCustomers(cs);
                setHasMoreCustomers(cs.length >= CUSTOMER_PAGE_SIZE);
            }
        } catch (err) {
            console.error("Search customers error:", err);
        } finally {
            setIsLoadingMoreCustomers(false);
        }
    }, []);

    const loadMoreCustomersAction = useCallback(async () => {
        if (loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setIsLoadingMoreCustomers(true);
        const nextPage = customerPageRef.current + 1;
        const activeSearch = customerSearchRef.current;
        try {
            const cs = await siteSalesSummaryProvider.getCustomers(activeSearch, nextPage, CUSTOMER_PAGE_SIZE);
            if (customerSearchRef.current === activeSearch) {
                setCustomers(prev => {
                    const existing = new Set(prev.map(p => p.customer_code));
                    const unique = cs.filter(c => !existing.has(c.customer_code));
                    return [...prev, ...unique];
                });
                customerPageRef.current = nextPage;
                setHasMoreCustomers(cs.length >= CUSTOMER_PAGE_SIZE);
            }
        } catch (err) {
            console.error("Load more customers error:", err);
        } finally {
            loadingMoreRef.current = false;
            setIsLoadingMoreCustomers(false);
        }
    }, []);

    return {
        worklist,
        salesmen,
        customers,
        hasMoreCustomers,
        isLoadingMoreCustomers,
        salesTypes,
        companyData,
        templates,
        isLoading,
        isStatsLoading,
        error,
        totalCount,
        stats,
        fetchWorklist,
        fetchStats,
        fetchDetails,
        fetchUtilityData,
        fetchAllForExport,
        searchCustomersAction,
        loadMoreCustomersAction,
    };
};

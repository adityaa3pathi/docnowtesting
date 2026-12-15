'use client';

import { useState, useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import {
    LayoutDashboard,
    ToggleRight,
    BarChart3,
    Users,
    ShoppingCart,
    Wallet,
    Gift,
    Settings,
    FileText,
    FileSpreadsheet,
    ChevronLeft,
    ChevronRight,
    LogOut,
    Loader2,
    Ticket,
    IndianRupee,
    Menu,
    X,
    Home,
    Shield,
    PhoneCall,
    Building2,
    AlertTriangle,
    Star,
    TestTube,
    Package,
    Tent,
    Sliders,
    Stethoscope,
    Tags,
    Scale,
    ClipboardCheck,
    CalendarClock,
    Radio,
    Megaphone,
    Pill,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '@/contexts/AuthContext';
import { DocnowLogo } from '@/components/DocnowLogo';
import api from '@/lib/api';
import { useMedicineSummary } from '@/hooks/useMedicineSummary';

// Navigation items matching the design
const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, href: '/super-admin/dashboard' },
    { id: 'sales-report', label: 'Sales Report', icon: BarChart3, href: '/super-admin/sales-report' },
    { id: 'settlement-report', label: 'Settlement Report', icon: FileSpreadsheet, href: '/super-admin/settlement-report' },
    { id: 'users', label: 'Users', icon: Users, href: '/super-admin/users' },
    { id: 'orders', label: 'Orders', icon: ShoppingCart, href: '/super-admin/orders' },
    { id: 'wallets', label: 'Wallets', icon: Wallet, href: '/super-admin/wallets' },
    { id: 'promos', label: 'Promo Codes', icon: Ticket, href: '/super-admin/promos' },
    { id: 'hero-slides', label: 'Hero Slides CMS', icon: Sliders, href: '/super-admin/hero-slides' },
    { id: 'featured-packages', label: 'Featured Packages', icon: Star, href: '/super-admin/featured-packages' },
    { id: 'featured-tests', label: 'Featured Tests', icon: TestTube, href: '/super-admin/featured-tests' },
    { id: 'catalog', label: 'Catalog', icon: Package, href: '/super-admin/catalog' },
    { id: 'medicines', label: 'Medicines', icon: Pill, href: '/super-admin/medicines' },
    { id: 'callbacks', label: 'Callbacks', icon: PhoneCall, href: '/super-admin/callbacks' },
    { id: 'corporate-inquiries', label: 'Corporate Inquiries', icon: Building2, href: '/super-admin/corporate-inquiries' },
    { id: 'referrals', label: 'Referrals', icon: Gift, href: '/super-admin/referrals' },
    { id: 'notifications', label: 'Push Campaigns', icon: Megaphone, href: '/super-admin/notifications' },
    { id: 'settings', label: 'System Settings', icon: Settings, href: '/super-admin/settings' },
    { id: 'features', label: 'Feature Flags', icon: ToggleRight, href: '/super-admin/features' },
    { id: 'camps', label: 'Health Camps', icon: Tent, href: '/super-admin/camps' },
    { id: 'failed-orders', label: 'Failed Orders', icon: AlertTriangle, href: '/super-admin/failed-orders' },
    { id: 'consult-doctors', label: 'Consult Doctors', icon: Stethoscope, href: '/super-admin/consult-doctors' },
    { id: 'consult-specialties', label: 'Specialties', icon: Tags, href: '/super-admin/consult-specialties' },
    { id: 'consult-rules', label: 'Consult Rules', icon: Scale, href: '/super-admin/consult-rules' },
    { id: 'consult-review', label: 'Consult Review', icon: ClipboardCheck, href: '/super-admin/consult-review' },
    { id: 'consult-changes', label: 'Doctor Changes', icon: ClipboardCheck, href: '/super-admin/consult-changes' },
    { id: 'consult-online', label: 'Online Now', icon: Radio, href: '/super-admin/consult-online' },
    { id: 'consult-appointments', label: 'Consult Appointments', icon: CalendarClock, href: '/super-admin/consult-appointments' },
    { id: 'consult-payouts', label: 'Doctor Payouts', icon: IndianRupee, href: '/super-admin/consult-payouts' },
    { id: 'reviews', label: 'Reviews', icon: Star, href: '/super-admin/reviews' },
    { id: 'audit', label: 'Audit Logs', icon: FileText, href: '/super-admin/audit-logs' },
];


export default function SuperAdminLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const { logout, isInitialized } = useAuth();
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [adminName, setAdminName] = useState<string>('Admin');
    // New prescriptions and call backs waiting on the Medicines page.
    const medicineSummary = useMedicineSummary(!isLoading);
    const badgeFor = (id: string) => (id === 'medicines' && medicineSummary?.new ? medicineSummary.new : 0);

    // Auth guard - check if user is SUPER_ADMIN
    useEffect(() => {
        if (!isInitialized) return;

        const checkAuth = async () => {
            try {
                // Check admin access by calling health endpoint
                const res = await api.get('/admin/health');
                console.log('[Admin] Health check response:', res.status);

                const data = res.data;
                setAdminName(data.admin || 'Admin');
                setIsLoading(false);
            } catch (error: unknown) {
                console.error('Admin auth error:', error);
                const response = (error as { response?: { status?: number; data?: { error?: string } } }).response;
                if (response && response.status !== 401) {
                    toast.error(`Admin access denied: ${response.data?.error || 'Not authorized'}. Please login as SUPER_ADMIN.`);
                }
                router.push('/');
            }
        };

        checkAuth();
    }, [router, isInitialized]);

    // Close mobile menu on route change
    useEffect(() => {
        setMobileMenuOpen(false);
    }, [pathname]);

    const handleLogout = () => {
        logout();
        router.push('/');
    };

    // Get active nav item from pathname
    const getActiveItem = () => {
        const item = navItems.find((item) => pathname.startsWith(item.href));
        return item?.id || 'dashboard';
    };

    if (isLoading) {
        return (
            <div className="flex h-screen bg-[#F4F0FA]">
                {/* Show sidebar shell immediately for instant feedback */}
                <aside className="hidden lg:flex flex-col w-64 bg-[#4b2192] text-white">
                    <div className="p-6 border-b border-white/10">
                        <DocnowLogo
                            href="/super-admin/dashboard"
                            width={148}
                            height={36}
                            panel
                            imageClassName="max-h-9 w-auto"
                            subtitle="Super Admin"
                            subtitleClassName="text-white/70"
                        />
                    </div>
                    <nav className="flex-1 p-4 space-y-2 overflow-y-auto">
                        {navItems.map((item) => {
                            const Icon = item.icon;
                            return (
                                <div
                                    key={item.id}
                                    className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-white/30"
                                >
                                    <span className="flex-shrink-0"><Icon size={20} /></span>
                                    <span className="text-sm">{item.label}</span>
                                </div>
                            );
                        })}
                    </nav>
                </aside>
                <div className="flex-1 flex flex-col overflow-hidden">
                    <header className="h-14 bg-white border-b border-gray-200 flex items-center px-4 gap-3 lg:hidden flex-shrink-0 shadow-sm">
                        <button className="p-2 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors">
                            <Menu size={22} />
                        </button>
                        <DocnowLogo href="/super-admin/dashboard" width={132} height={32} imageClassName="max-h-8 w-auto" />
                        <span className="text-xs text-gray-400 font-medium">Admin</span>
                    </header>
                    <main className="flex-1 flex items-center justify-center">
                        <div className="flex flex-col items-center gap-4">
                            <Loader2 className="h-8 w-8 animate-spin text-[#4b2192]" />
                            <p className="text-gray-600">Verifying admin access...</p>
                        </div>
                    </main>
                </div>
            </div>
        );
    }

    const SidebarContent = ({ onItemClick }: { onItemClick?: () => void }) => (
        <>
            {/* Logo Area */}
            <div className="p-6 border-b border-white/10">
                <div className="flex items-center justify-between">
                    <DocnowLogo
                        href="/super-admin/dashboard"
                        width={148}
                        height={36}
                        panel
                        imageClassName="max-h-9 w-auto"
                        subtitle="Super Admin"
                        subtitleClassName="text-white/70"
                    />
                    {/* Close button for mobile, collapse toggle for desktop */}
                    <button
                        onClick={() => {
                            if (onItemClick) {
                                onItemClick();
                            } else {
                                setSidebarCollapsed(!sidebarCollapsed);
                            }
                        }}
                        className="p-2 rounded-lg hover:bg-white/10 transition-colors lg:block"
                        aria-label={onItemClick ? 'Close menu' : sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        {onItemClick ? (
                            <X size={20} />
                        ) : sidebarCollapsed ? (
                            <ChevronRight size={20} />
                        ) : (
                            <ChevronLeft size={20} />
                        )}
                    </button>
                </div>
            </div>

            {/* Navigation */}
            <nav className="flex-1 p-4 space-y-2 overflow-y-auto">
                {navItems.map((item) => {
                    const isActive = getActiveItem() === item.id;
                    const Icon = item.icon;

                    return (
                        <Link
                            key={item.id}
                            href={item.href}
                            onClick={onItemClick}
                            className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${isActive
                                ? 'bg-white/20 text-white'
                                : 'text-white/70 hover:bg-white/10 hover:text-white'
                                }`}
                        >
                            <span className="flex-shrink-0">
                                <Icon size={20} />
                            </span>
                            <span className="text-sm">{item.label}</span>
                            {badgeFor(item.id) ? (
                                <span className="ml-auto min-w-5 rounded-full bg-amber-400 px-1.5 text-center text-xs font-bold text-gray-900" aria-label={`${badgeFor(item.id)} new`}>
                                    {badgeFor(item.id) > 99 ? '99+' : badgeFor(item.id)}
                                </span>
                            ) : null}
                        </Link>
                    );
                })}
            </nav>

            {/* Mode Switcher */}
            <div className="px-4 pb-2 border-b border-white/10 mb-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-white/30 mb-2">Switch Mode</p>
                <Link
                    href="/"
                    onClick={onItemClick}
                    className="w-full flex items-center gap-3 px-4 py-2.5 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                >
                    <Home size={18} />
                    <span>Exit to Site</span>
                </Link>
                <Link
                    href="/manager"
                    onClick={onItemClick}
                    className="w-full flex items-center gap-3 px-4 py-2.5 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                >
                    <Shield size={18} />
                    <span>Manager Panel</span>
                </Link>
            </div>

            {/* Admin Info & Logout */}
            <div className="p-4">
                <div className="mb-3 px-4">
                    <p className="text-sm font-medium">{adminName}</p>
                    <p className="text-xs text-white/50">Super Admin</p>
                </div>
                <button
                    onClick={() => {
                        onItemClick?.();
                        handleLogout();
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors"
                >
                    <LogOut size={20} />
                    <span className="text-sm">Logout</span>
                </button>
            </div>
        </>
    );

    return (
        <div className="flex h-screen bg-[#F4F0FA]">
            {/* Desktop Sidebar */}
            <aside
                className={`hidden lg:flex flex-col bg-[#4b2192] text-white transition-all duration-300 ${sidebarCollapsed ? 'w-20' : 'w-64'
                    }`}
            >
                {/* Desktop: collapsed sidebar shows only icons */}
                {sidebarCollapsed ? (
                    <>
                        <div className="p-4 border-b border-white/10 flex justify-center">
                            <button
                                onClick={() => setSidebarCollapsed(false)}
                                className="p-2 rounded-lg hover:bg-white/10 transition-colors"
                                aria-label="Expand sidebar"
                            >
                                <ChevronRight size={20} />
                            </button>
                        </div>
                        <nav className="flex-1 p-2 space-y-2 overflow-y-auto">
                            {navItems.map((item) => {
                                const isActive = getActiveItem() === item.id;
                                const Icon = item.icon;
                                return (
                                    <Link
                                        key={item.id}
                                        href={item.href}
                                        className={`flex items-center justify-center p-3 rounded-lg transition-all ${isActive
                                            ? 'bg-white/20 text-white'
                                            : 'text-white/70 hover:bg-white/10 hover:text-white'
                                            }`}
                                        title={badgeFor(item.id) ? `${item.label} (${badgeFor(item.id)} new)` : item.label}
                                    >
                                        <span className="relative">
                                            <Icon size={20} />
                                            {badgeFor(item.id) ? <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-full bg-amber-400" aria-hidden /> : null}
                                        </span>
                                    </Link>
                                );
                            })}
                        </nav>
                        <div className="p-2 border-t border-white/10 space-y-1">
                            <Link
                                href="/"
                                className="w-full flex items-center justify-center p-3 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors"
                                title="Exit to Site"
                            >
                                <Home size={20} />
                            </Link>
                            <Link
                                href="/manager"
                                className="w-full flex items-center justify-center p-3 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors"
                                title="Manager Panel"
                            >
                                <Shield size={20} />
                            </Link>
                            <button
                                onClick={handleLogout}
                                className="w-full flex items-center justify-center p-3 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors"
                                title="Logout"
                            >
                                <LogOut size={20} />
                            </button>
                        </div>
                    </>
                ) : (
                    <SidebarContent />
                )}
            </aside>

            {/* Mobile Overlay */}
            {mobileMenuOpen && (
                <div
                    className="fixed inset-0 bg-black/50 z-40 lg:hidden"
                    onClick={() => setMobileMenuOpen(false)}
                />
            )}

            {/* Mobile Sidebar */}
            <aside
                className={`fixed inset-y-0 left-0 z-50 w-64 bg-[#4b2192] text-white transform transition-transform duration-300 lg:hidden flex flex-col ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
                    }`}
            >
                <SidebarContent onItemClick={() => setMobileMenuOpen(false)} />
            </aside>

            {/* Main Content */}
            <div className="flex-1 flex flex-col overflow-hidden">
                {/* Mobile Header */}
                <header className="h-14 bg-white border-b border-gray-200 flex items-center px-4 gap-3 lg:hidden flex-shrink-0 shadow-sm">
                    <button
                        onClick={() => setMobileMenuOpen(true)}
                        className="p-2 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors"
                        aria-label="Open navigation"
                    >
                        <Menu size={22} />
                    </button>
                    <DocnowLogo href="/super-admin/dashboard" width={132} height={32} imageClassName="max-h-8 w-auto" />
                    <span className="text-xs text-gray-400 font-medium">Admin</span>
                </header>

                {/* Page Content */}
                <main className="flex-1 overflow-auto">
                    <div className="p-4 sm:p-6 lg:p-8">{children}</div>
                </main>
            </div>
        </div>
    );
}

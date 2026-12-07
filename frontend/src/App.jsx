import { NavLink, Route, Routes } from "react-router-dom";
import Dashboard from "./pages/Dashboard.jsx";
import CompanyDetail from "./pages/CompanyDetail.jsx";
import Settings from "./pages/Settings.jsx";
import Bonds from "./pages/Bonds.jsx";
import Calendar from "./pages/Calendar.jsx";

// label은 데스크톱 상단 메뉴, short는 휴대폰 하단 탭바에 쓴다. icon은 24x24 선 아이콘의 path.
const NAV = [
  { to: "/", end: true, label: "대시보드", short: "대시보드", icon: "M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10" },
  { to: "/calendar", label: "영업기회 캘린더", short: "캘린더", icon: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" },
  { to: "/bonds", label: "회사채 만기", short: "회사채", icon: "M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h4" },
  { to: "/settings", label: "설정", short: "설정", icon: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4" },
];

const navLinkClass = ({ isActive }) =>
  `px-3 py-2 rounded-md text-sm font-medium ${
    isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-200"
  }`;

const tabClass = ({ isActive }) =>
  `flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] ${isActive ? "font-semibold text-slate-900" : "text-slate-400"}`;

export default function App() {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b bg-white md:static">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3">
          <h1 className="text-base font-bold md:text-lg">거래처 재무·뉴스 모니터링</h1>
          <nav className="hidden gap-1 md:flex">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={navLinkClass}>
                {n.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>

      {/* 휴대폰에서는 하단 탭바 높이만큼 아래 여백을 둔다 */}
      <main className="mx-auto max-w-6xl px-3 pb-24 pt-4 md:px-4 md:py-6">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/company/:corpCode" element={<CompanyDetail />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/bonds" element={<Bonds />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>

      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 flex border-t bg-white md:hidden print:hidden" aria-label="주 메뉴">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={tabClass}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={n.icon} />
            </svg>
            {n.short}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

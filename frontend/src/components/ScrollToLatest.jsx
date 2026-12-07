import { useEffect, useRef } from "react";

// 가로로 긴 기간별 표: 처음에 오른쪽 끝(최신 기간)이 보이게 스크롤해 둔다.
export default function ScrollToLatest({ children, dependsOn }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [dependsOn]);
  return (
    <>
      <p className="mb-1 text-right text-[11px] text-slate-400 sm:hidden">← 옆으로 밀면 이전 기간</p>
      <div ref={ref} className="overflow-x-auto">
        {children}
      </div>
    </>
  );
}

// 회사채 화면에서 기본으로 보여주는 신용등급(A급 이상, A- 포함). BBB+ 이하와 무등급은 필터로 켜야 보인다.
export const MAIN_RATINGS = ["AAA", "AA+", "AA", "AA-", "A+", "A", "A-"];
export const isMainRating = (rating) => MAIN_RATINGS.includes(rating);

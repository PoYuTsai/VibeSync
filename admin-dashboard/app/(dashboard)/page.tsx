import { redirect } from "next/navigation";

// 首頁就是「今日」。
export default function HomePage() {
  redirect("/today");
}

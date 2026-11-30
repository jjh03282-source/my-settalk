/**
 * 나만의 셋톡 · Supabase 연결 설정
 *
 * 아래 두 값은 브라우저에 노출되어도 안전한 '공개(anon/publishable)' 키입니다.
 * = 절대 service_role / secret 키를 이 파일에 넣지 마십시오. =
 * 접근 제어는 Supabase 의 RLS(Row Level Security) 정책이 담당합니다.
 */
window.SETTALK_CONFIG = {
  supabaseUrl: 'https://dgpiujsdqnjobscqpnct.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRncGl1anNkcW5qb2JzY3FwbmN0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU5MzY2NzEsImV4cCI6MjEwMTUxMjY3MX0.TXUFDum5EoVQnap7wG9McPNVp0SGrDlzn00YNDhiWpg',
  bucket: 'settalk-images',
  appName: '나만의 셋톡',
  maxImageEdge: 1280,
  imageQuality: 0.82,
  pageSize: 40
};

import { Icon, Panel } from "./components";

type Site = { question: string; name: string; url: string; how: string };
const sites: Site[] = [
  { question: "哪个模型整体更强、更快、更便宜", name: "Artificial Analysis", url: "https://artificialanalysis.ai/leaderboards/models", how: "看各模型的综合能力、速度和价格对比。" },
  { question: "大家盲测更喜欢哪个", name: "Arena 榜单", url: "https://arena.ai/leaderboard", how: "由用户匿名投票排名，分文字、网页、图片等类别看。" },
  { question: "同一个问题，两个模型谁答得好", name: "Arena 对比", url: "https://arena.ai/leaderboard", how: "点 New Chat，选 Compare Models Side by Side，输入自己的问题。" },
  { question: "Codex 最近有没有变差", name: "MarginLab · Codex", url: "https://marginlab.ai/trackers/codex/", how: "每天用真实编程题测一次，看当天通过率有没有明显低于基准线。" },
  { question: "Claude Code 最近有没有变差", name: "MarginLab · Claude Code", url: "https://marginlab.ai/trackers/claude-code/", how: "做法同上，测的是 Claude Code。" },
  { question: "大家的 Codex 和 Claude 最近有没有被悄悄降级", name: "ModelDial", url: "https://modeldial.com/status", how: "用许多账号持续测试，给出旗舰模型没有被换掉的比例。用的什么题没有公开。" },
  { question: "没有 Codex，也想查是哪个模型在回答", name: "ModelTrace", url: "https://xqy2006.github.io/ModelTrace/", how: "把网页给出的三道题发给要查的 AI，再用回答算出最像哪个模型。体检里的数字指纹就是用它的办法。" },
  { question: "画出来的鹈鹕能得几分", name: "Pelican Score", url: "https://pelicanscore.com/", how: "上传模型画的 SVG，自动打分，不用注册。" },
];

function SiteCard({ site }: { site: Site }) {
  return <li><a href={site.url} target="_blank" rel="noreferrer">
    <strong>{site.question}</strong>
    <span>{site.name} <Icon name="arrow" size={13}/></span>
    <small>{site.how}</small>
  </a></li>;
}

export function SiteGuide() {
  return <>
    <Panel title="第三方评测网站">
      <ul className="site-guide">{sites.map((site) => <SiteCard key={site.name} site={site}/>)}</ul>
    </Panel>
    <Panel title="中转站模型验证">
      <ul className="site-guide"><SiteCard site={{ question: "中转站给的是不是它说的那个模型", name: "modeltool.cn", url: "https://www.modeltool.cn/", how: "先用不填密钥的手动模式：复制题目，把回答贴回去。" }}/></ul>
      <p className="muted">该站未注明运营方，请勿提交常用 API 密钥。如需测试，请使用限额密钥并在用后撤销。</p>
    </Panel>
  </>;
}

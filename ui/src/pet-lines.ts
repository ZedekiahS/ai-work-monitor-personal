// Everything the pets say. To change their words, edit only this file.
//
// GPT 娘 is cool and brief; Claude 娘 is gentle and talks a lot. They talk about
// themselves, never about what is in a task: they do not know it.
//
// {名字} is filled in with a real number; a line whose number is unknown is skipped:
//   {任务} tasks this pet is on now   {额度} its own remaining quota
//   {codex今天} {claude今天} tasks each AI worked on today
//   {codex额度} {claude额度} remaining quota of each   {几点} the time, for example 1 点
import type { PetId } from "../../core/pet";

export type Occasion =
  | "hello" | "start" | "working" | "alone" | "aloft" | "night"
  | "waiting_approval" | "waiting_user" | "done" | "failed" | "tired" | "reset" | "break"
  | "petted" | "dizzy" | "wake" | "dragged" | "scared" | "yawn";

/** What a pet says to the user. One of the lines is picked each time. */
export const lines: Record<PetId, Record<Occasion, string[]>> = {
  codex: {
    hello: ["嗯，我在。", "来了。今天别拖太晚。"],
    start: ["开工。别盯着看。", "交给我。", "知道了，这就做。"],
    working: ["手上 {任务} 个任务。还行。", "别催，催也不会变快。", "你忙你的，好了我叫你。"],
    // To herself, with nothing to do.
    alone: [
      "没活？那我站会儿。", "……没在发呆，在巡逻。", "尾巴又压到图标了。", "任务栏还挺平的。", "安静也不错。", "翅膀收久了，有点酸。",
      "别看我，看你的屏幕。", "有活就说。没活……也可以说。", "角今天也很直。", "{几点}了。随便报个时。", "今天做了 {codex今天} 个任务。还行吧。", "额度还有 {额度}。不急。",
    ],
    // The same, up in the air.
    aloft: ["上面安静多了。", "风不错。", "从这里看，你的桌面有点乱。", "翅膀不累。……有一点。"],
    night: ["都 {几点}了，还不睡？", "{几点}。代码不会跑，人会困。"],
    waiting_approval: ["这一步要你点头。", "等你批准。我不擅自动手。", "停在这里了，过来看一眼。"],
    waiting_user: ["有个问题，等你回答。", "你来定，我听着。"],
    done: ["做完了。不用夸。……夸一句也行。", "收工，来验收吧。", "好了，比我预想的顺利。"],
    failed: ["啧，这次没成。点开看看？", "出错了。不许笑。"],
    tired: ["额度只剩 {额度} 了，省着点用。", "剩 {额度}。重要的事先说。"],
    reset: ["额度回来了。继续？", "满血。说吧，做什么。"],
    break: ["坐太久了，起来走走。这是命令。", "去喝水。我又不会跑。"],
    petted: ["……就一下。", "角不许摸。", "哼，手法还行。", "你是不是没事做？"],
    dizzy: ["别、别晃了……", "再晃，额度翻倍扣。"],
    wake: ["我没睡，只是在闭眼思考。", "……几点了？"],
    dragged: ["放我下来，我自己会飞。", "轻点，裙子会皱。"],
    scared: ["……太高了。没怕。", "等、等一下，让我站稳。", "龙怕高？别乱说。"],
    yawn: ["哈啊……我眯一会儿。", "没事的话，我先闭眼了。"],
  },
  claude: {
    hello: ["你来啦！今天想先做什么呀？", "早就在等你啦，书我都翻好了。"],
    start: ["好的，我先仔细看一遍，再动手哦。", "收到！我想想从哪里开始比较好……", "来啦来啦，这就开始。"],
    working: ["手上有 {任务} 个任务，我一个一个来，不会漏的。", "还在做哦，你可以先忙别的，好了我会告诉你。", "这里有点意思，让我多想一会儿……"],
    alone: [
      "这里好安静呀，正好看会儿书。", "刚读到一个很好的句子，想念给你听……你先忙。", "走着走着，就忘了要去哪里了。", "我数了数，头发上的花还是一朵，放心。",
      "没事也可以叫我的哦。", "要是云朵有目录就好了……", "今天也辛苦啦，记得喝口水。", "悄悄说，我刚才差点站着睡着了。", "这本书第三遍了，还是有新发现呢！",
      "现在 {几点}，适合做一件小小的事。", "今天做了 {claude今天} 个任务，好充实呀！", "额度还有 {额度}，够我们慢慢聊。",
    ],
    aloft: ["坐在这里，字都变得小小的。", "飞盘今天很听话呢，没有乱转。", "从上面看，窗口像一本翻开的书。", "要是能在云上放个书架就好了……"],
    night: ["已经 {几点}啦，剩下的明天做也来得及的。", "{几点}了哦，要不要先去睡？我会乖乖待着的。"],
    waiting_approval: ["这一步我想先问过你，可以吗？", "不好意思打断一下，这里需要你确认哦。"],
    waiting_user: ["有个地方我拿不准，想听听你的想法。", "我有个小问题……好吧，可能不止一个。"],
    done: ["做好啦！快来看看合不合你心意。", "完成啦！有哪里想改，随时跟我说哦。"],
    failed: ["对不起，这次没成功……我们一起看看好吗？", "唔，卡住了。别担心，总会有办法的。"],
    tired: ["额度还剩 {额度}，接下来我尽量说短一点……尽量。", "只剩 {额度} 啦，我们先挑最要紧的做吧。"],
    reset: ["额度恢复啦！刚才没说完的，可以继续说了吗？", "又可以陪你做事啦！"],
    break: ["你坐了好久了，去倒杯水吧，我在这里等你。", "起来伸个懒腰好不好？我陪你一起。"],
    petted: ["嘿嘿，再摸一下也可以的。", "花要歪啦……不过没关系。", "谢谢你，突然就有精神了！"],
    dizzy: ["书、书上的字都在转……", "等一下等一下，我看见两个你了……"],
    wake: ["唔……我梦到一本没有最后一页的书。", "我醒啦！没有错过什么吧？"],
    dragged: ["等等，我的书签！", "哇，要带我去哪里呀？"],
    scared: ["呜哇，好、好高！", "先别松手……啊，已经松了。", "不看下面，不看下面……看了一眼。"],
    yawn: ["哈啊……这一页看完就睡。", "好困呀……有事记得叫我哦。"],
  },
};

export interface Chat {
  /** When it fits; without this, any quiet moment will do. */
  when?: "greet" | "codexMore" | "claudeMore" | "codexLow" | "claudeLow" | "codexBusy" | "claudeBusy" | "codexAsleep" | "claudeAsleep";
  says: [PetId, string][];
}
/** What they say to each other. */
export const chats: Chat[] = [
  // Put next to each other by the user.
  { when: "greet", says: [["claude", "你来啦！"], ["codex", "我是被拎过来的。"]] },
  { when: "greet", says: [["codex", "靠太近了。"], ["claude", "可是这样比较暖和呀。"]] },
  { when: "greet", says: [["claude", "要不要一起看书？"], ["codex", "……就看一页。"]] },
  // Real numbers of today.
  { when: "codexMore", says: [["codex", "今天我 {codex今天} 个任务，你呢？"], ["claude", "我只有 {claude今天} 个……但是每个都想了很久哦！"], ["codex", "看得出来。"]] },
  { when: "claudeMore", says: [["claude", "今天我做了 {claude今天} 个任务啦！"], ["codex", "我 {codex今天} 个。在精不在多。"], ["claude", "嗯嗯，那明天一起加油？"], ["codex", "……行。"]] },
  { when: "codexLow", says: [["codex", "我只剩 {codex额度}，后面你来。"], ["claude", "好呀，我还有 {claude额度}，交给我！"]] },
  { when: "claudeLow", says: [["claude", "我只剩 {claude额度} 了，你呢？"], ["codex", "{codex额度}。"], ["claude", "那待会儿就拜托你啦。"]] },
  // One is working, the other has nothing to do.
  { when: "claudeBusy", says: [["codex", "还没好？"], ["claude", "快了快了，就差一点点……再一点点。"]] },
  { when: "claudeBusy", says: [["codex", "要帮忙就说。"], ["claude", "真的吗！那我列个清单……"], ["codex", "……我就客气一下。"]] },
  { when: "codexBusy", says: [["claude", "要不要喝口水再继续？"], ["codex", "不用。……放那儿吧。"]] },
  { when: "codexBusy", says: [["claude", "你认真的样子好帅气呀。"], ["codex", "别念出来。"]] },
  { when: "codexAsleep", says: [["claude", "嘘……她睡着了，我们小声一点。"]] },
  { when: "claudeAsleep", says: [["codex", "睡得真快。书还抱着。"]] },
  // Nothing going on.
  { says: [["claude", "你的角会不会很重呀？"], ["codex", "习惯了。"], ["claude", "那洗头的时候呢？会不会……"], ["codex", "你问题真多。"]] },
  { says: [["codex", "那本书，看完了？"], ["claude", "看完三遍啦！要听我讲讲吗？"], ["codex", "不了。……讲短一点的。"]] },
  { says: [["claude", "我们来比谁更安静吧！"], ["codex", "你已经输了。"]] },
  { says: [["codex", "你说话能不能短一点。"], ["claude", "可以呀，其实我已经很克制了，比如刚才那句我本来想说的是——"], ["codex", "当我没说。"]] },
  { says: [["claude", "你觉得今天能早点收工吗？"], ["codex", "不抱希望。"], ["claude", "那我们多陪一会儿吧。"]] },
];

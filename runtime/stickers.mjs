// QQNT 的 emojiId。无完全同名表情时用语义接近的系统表情。
export const faces={
  盯:[269,'👀'],嫌弃:[323,'😒'],偷笑:[20,'🤭'],谢谢:[118,'🙏'],收到:[428,'👌'],记住了:[282,'🫡'],
  等一下:[124,'👌'],好困:[25,'🥱'],晚安:[384,'🌙'],炸毛:[18,'😤'],不理你:[211,'🙈'],
  生闷气:[326,'😠'],抱抱:[222,'🤗'],害怕:[206,'😨'],对不起:[106,'🥺'],呜呜:[9,'😭'],喜欢:[66,'❤️'],哭泣:[5,'😢']
};
export const tagPattern=/\[\s*表情\s*[:：]\s*([^\]\r\n]*)\]|\[表情\s*(\d{1,5})\]/gu;
export function faceIcon(name,id){
  return (name&&Object.hasOwn(faces,name)?faces[name]:Object.values(faces).find(x=>x[0]===Number(id)))?.[1]||({'0':'😮','3':'😶','8':'😴','12':'😜','13':'😁','14':'🙂','22':'🙄','32':'❓','49':'🤗','76':'👍','319':'🫶'})[id];
}

// 只将独立、合规的强烈情绪选择转成发送标签。历史示范和正文内的旧标签不触发动作。
export function cleanReply(text){
  return text.replace(tagPattern,'').replace(/(?:\[|【)\s*(?:表情包?|语音|CQ:(?:face|record|image))\s*(?:[:：,][^\]】\r\n]*)?[\]】]/giu,'').trim();
}
const strong=['惊喜','大笑','感动','委屈','难过','气愤','害怕','羞恼'];
const routine=new Set(['收到','记住了','谢谢','等一下','好困','晚安']);
export function stickerPolicy(rows,choices){
  const recent=rows.filter(m=>m.role==='assistant'&&!m.failed).slice(-6);
  const names=recent.some(m=>cleanReply(m.text)!==m.text.trim())?[]:
    choices.filter(name=>!routine.has(name)&&/^[\p{L}\p{N}_-]{1,40}$/u.test(name));
  const rule=names.length?'默认纯文字。只有我当下有非常强烈的情绪、文字难以传达时，才可在回复 JSON 同级另加 sticker 对象。两个字段分开填写，name 是表情文件名（不含扩展名），限 '+names.join('、')+'，emotion 是此刻的强烈情绪，限 '+strong.join('、')+'。普通接话、确认、问答、玩笑、轻微好感和收尾一律不加。':'只用文字表达情绪，不加表情包。';
  return {rule,apply(text,choice){
    const line=cleanReply(text);
    if(!line)throw Error('回复只有媒体标记，未发送');
    if(!names.includes(choice?.name)||!strong.includes(choice?.emotion)||
      /^(?:嗯+|哦+|好[的呀啊吧啦]?|行|知道了|收到了?|明白了?|谢谢|晚安|早安|看到了?|记住了?)[\s\p{P}\p{S}]*$/u.test(line))return line;
    return line+'[表情:'+choice.name+']';
  }};
}

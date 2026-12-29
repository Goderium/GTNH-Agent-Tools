// Locale.loadLocaleData and StringTranslate.parseLangFile in Minecraft 1.7.10
// replace numeric conversions before either raw or formatted lookup.
export function translateMui(call,args,language,printable,warn) {
  const langKey=call==="IKey.lang";
  const key=langKey && typeof args[0]==="function"?args[0]():args[0];
  if(typeof key!=="string")throw Error("Expected a localization key.");
  const pattern=Object.hasOwn(language??{},key)?language[key].replace(/%(\d+\$)?[\d.]*[df]/g,"%$1s"):key;
  if(call==="StatCollector.translateToLocal")return pattern;
  let values=args.slice(1);
  if(langKey && values.length===1 && typeof values[0]==="function")values=values[0]();
  else {
    if(values.length===1 && (Array.isArray(values[0]) || values[0]===null))values=values[0];
    // LangKey(String) supplies a null Object[], unlike an empty Java varargs array.
    if(langKey && !values?.length)values=null;
  }
  if(values!==null && !Array.isArray(values))throw Error("Expected translation argument array for "+key);
  function error(offset,reason) {
    warn({code:"format-error",key,call,pattern,offset,reason});
    return "Format error: "+pattern;
  }
  function format() {
    let out="",start=0,next=0,previous=-1;
    const token=/%(?:(\d+)\$)?([-<]*)(\d+)?(?:\.(\d+))?([sSbBdn%])/y;
    for(let i=pattern.indexOf("%");i>=0;i=pattern.indexOf("%",start)) {
      out+=pattern.slice(start,i);
      token.lastIndex=i;
      const match=token.exec(pattern);
      if(!match) {
        // A valid but unmodeled Java conversion is not evidence of a broken translation.
        const other=/%(?:\d+\$)?[-#+ 0,(<]*\d*(?:\.\d+)?(?:[tT][a-zA-Z]|[hHcCdoxXeEfgGaA])/y;
        other.lastIndex=i;
        if(other.test(pattern)) {
          warn({code:"format-unsupported",key,call,pattern,offset:i});
          return pattern;
        }
        return error(i,"Invalid conversion");
      }
      const [,index,flags,width,precision,conversion]=match;
      const left=flags.includes("-"),reuse=flags.includes("<");
      if(new Set(flags).size!==flags.length || left && !width || width?.startsWith("0") ||
        index!==undefined && (+index<1 || +index>2147483647) || +precision>2147483647)
        return error(i,"Invalid format specifier");
      if(+width>65536 || out.length>1000000)throw Error("Translation exceeds preview limits: "+key);
      let text;
      if(conversion==="%" || conversion==="n") {
        if(reuse || precision!==undefined || conversion==="n" && (width || flags))return error(i,"Invalid literal conversion");
        text=conversion==="%"?"%":"\n";
      } else {
        // Explicit argument numbers and %<s do not advance the ordinary index.
        const n=reuse?previous:index===undefined?next++:+index-1;
        if(n<0 || values!==null && n>=values.length)return error(i,"Missing argument");
        previous=n;
        const value=values===null?null:values[n];
        if(conversion==="d" && (precision!==undefined || value!=null && !Number.isInteger(+value)))
          return error(i,"Invalid decimal argument");
        text=conversion.toLowerCase()==="b"?String(value!=null && value!==false):printable(value);
        if(precision!==undefined)text=text.slice(0,+precision);
        if(conversion==="S" || conversion==="B")text=text.toUpperCase();
      }
      out+=left?text.padEnd(+width):text.padStart(+width);
      start=token.lastIndex;
    }
    return out+pattern.slice(start);
  }
  const result=format();
  return langKey?result.replaceAll("\\n","\n"):result;
}

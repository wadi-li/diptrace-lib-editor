import pathlib
r=pathlib.Path(__file__).parent
core=(r/'src/core.js').read_text(encoding='utf-8')
html=(r/'src/app.html').read_text(encoding='utf-8')
assert '/*__CORE__*/' in html
out=html.replace('/*__CORE__*/',core.replace('</script','<\\/script'))
(r/'dist').mkdir(exist_ok=True)
(r/'dist/diptrace_lib_editor.html').write_text(out,encoding='utf-8')
print(len(out))

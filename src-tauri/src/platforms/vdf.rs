//! Minimal parser for Valve's text KeyValues (VDF/ACF) format.

use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub enum Vdf {
    Str(String),
    Obj(BTreeMap<String, Vdf>),
}

impl Vdf {
    /// Case-insensitive child lookup (Valve files are inconsistent about key case).
    pub fn get(&self, key: &str) -> Option<&Vdf> {
        match self {
            Vdf::Obj(m) => m.get(key).or_else(|| m.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v)),
            _ => None,
        }
    }
    pub fn path(&self, keys: &[&str]) -> Option<&Vdf> {
        keys.iter().try_fold(self, |v, k| v.get(k))
    }
    pub fn str(&self, key: &str) -> Option<&str> {
        match self.get(key) {
            Some(Vdf::Str(s)) => Some(s.as_str()),
            _ => None,
        }
    }
    pub fn i64(&self, key: &str) -> Option<i64> {
        self.str(key).and_then(|s| s.trim().parse().ok())
    }
    pub fn entries(&self) -> impl Iterator<Item = (&String, &Vdf)> {
        let m = match self {
            Vdf::Obj(m) => Some(m),
            _ => None,
        };
        m.into_iter().flat_map(|m| m.iter())
    }
}

struct Lexer<'a> {
    chars: std::iter::Peekable<std::str::Chars<'a>>,
}

#[derive(Debug, PartialEq)]
enum Tok {
    Str(String),
    Open,
    Close,
}

impl<'a> Lexer<'a> {
    fn next(&mut self) -> Option<Tok> {
        loop {
            let c = *self.chars.peek()?;
            if c.is_whitespace() {
                self.chars.next();
            } else if c == '/' {
                // line comment
                self.chars.next();
                if self.chars.peek() == Some(&'/') {
                    for c in self.chars.by_ref() {
                        if c == '\n' {
                            break;
                        }
                    }
                }
            } else if c == '{' {
                self.chars.next();
                return Some(Tok::Open);
            } else if c == '}' {
                self.chars.next();
                return Some(Tok::Close);
            } else if c == '"' {
                self.chars.next();
                let mut s = String::new();
                while let Some(c) = self.chars.next() {
                    match c {
                        '\\' => match self.chars.next() {
                            Some('n') => s.push('\n'),
                            Some('t') => s.push('\t'),
                            Some(o) => s.push(o),
                            None => break,
                        },
                        '"' => break,
                        _ => s.push(c),
                    }
                }
                return Some(Tok::Str(s));
            } else {
                // unquoted token
                let mut s = String::new();
                while let Some(&c) = self.chars.peek() {
                    if c.is_whitespace() || c == '{' || c == '}' || c == '"' {
                        break;
                    }
                    s.push(c);
                    self.chars.next();
                }
                return Some(Tok::Str(s));
            }
        }
    }
}

fn parse_obj(lx: &mut Lexer, top: bool) -> BTreeMap<String, Vdf> {
    let mut map = BTreeMap::new();
    while let Some(tok) = lx.next() {
        match tok {
            Tok::Close if !top => break,
            Tok::Close => continue,
            Tok::Open => continue,
            Tok::Str(key) => match lx.next() {
                Some(Tok::Str(v)) => {
                    map.insert(key, Vdf::Str(v));
                }
                Some(Tok::Open) => {
                    let child = parse_obj(lx, false);
                    map.insert(key, Vdf::Obj(child));
                }
                _ => break,
            },
        }
    }
    map
}

pub fn parse(text: &str) -> Vdf {
    let mut lx = Lexer { chars: text.chars().peekable() };
    Vdf::Obj(parse_obj(&mut lx, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_app_manifest() {
        let txt = r#"
"AppState"
{
	"appid"		"620"
	"name"		"Portal 2"
	"StateFlags"		"4"
	"installdir"		"Portal 2"
	"SizeOnDisk"		"12345"
	"UserConfig" { "language" "english" }
}"#;
        let v = parse(txt);
        let app = v.get("AppState").unwrap();
        assert_eq!(app.str("name"), Some("Portal 2"));
        assert_eq!(app.i64("appid"), Some(620));
        assert_eq!(app.path(&["UserConfig"]).unwrap().str("language"), Some("english"));
        // case-insensitive
        assert_eq!(app.i64("stateflags"), Some(4));
    }

    #[test]
    fn handles_escapes_and_comments() {
        let v = parse("// comment\n\"a\" { \"path\" \"C:\\\\Games\\\\Steam\" }");
        assert_eq!(v.get("a").unwrap().str("path"), Some("C:\\Games\\Steam"));
    }
}

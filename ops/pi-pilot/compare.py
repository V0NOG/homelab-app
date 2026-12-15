import argparse,subprocess,tempfile,tracemalloc
from pathlib import Path
parser = argparse.ArgumentParser(description='Compare synthetic book/audiobook scans.')
parser.add_argument('--baseline-source', type=Path,
                    help='Trusted baseline library_scan.py exported from Git; avoids Git inside the runner')
args = parser.parse_args()
src='backend/app/services/media/library_scan.py'
old,new={},{}
baseline = (args.baseline_source.read_bytes() if args.baseline_source else
            subprocess.check_output(['git','show','500ea6e:'+src]))
exec(baseline,old)
exec(Path(src).read_text(),new)
with tempfile.TemporaryDirectory() as d:
 root=Path(d)
 for i in range(100):
  sub=root/str(i);sub.mkdir()
  for j in range(60):
   (sub/(str(j)+['.epub','.mp3','.jpg'][j%3])).write_bytes(b'123')
 real=Path.stat
 def count(*a,**kw):
  global calls
  calls+=1
  return real(*a,**kw)
 Path.stat=count
 for f,limit in [('recent_books',500),('audiobook_library',120)]:
  results=[]
  for ns in (old,new):
   calls=0
   tracemalloc.start()
   results.append(ns[f](root,limit))
   print(f,calls,tracemalloc.get_traced_memory()[1])
   tracemalloc.stop()
  assert results[0]==results[1]
 Path.stat=real

@echo off
rem Analyse YouTube songs and save them to the Stomper library (Supabase).
rem   analyze.bat                      work through the songs queued from the app
rem   analyze.bat <url-or-id> [...]    these songs first, then the queue (--no-queue: these only)
rem   analyze.bat <url-or-id> --title "Title" --artist "Artist"
rem No commit or push: the app reads the library from Supabase, so reload to see the song.
"%~dp0.venv\Scripts\python.exe" "%~dp0analyze.py" %*

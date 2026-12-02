-- Ableton Mixing Station.app: the bridge runs while the app runs. Quit the app (Cmd+Q or the Dock menu) to stop it;
-- click the Dock icon for the status. scripts/make-app.sh fills in the project folder and builds the app.
global root, logFile, pgid

on run
	set root to "__ROOT__"
	set logFile to POSIX path of (path to library folder from user domain) & "Logs/Ableton Mixing Station.log"
	set pgid to 0

	if (do shell script "/usr/sbin/lsof -nP -iTCP:8810 -sTCP:LISTEN -t || true") is not "" then
		display alert "Ableton Mixing Station is already running" message "Something else is using port 8810, most likely a bridge started from Terminal. Stop it there, then open Ableton Mixing Station again."
		quit
		return
	end if

	-- its own process group, so quitting stops the bridge, the adb loop and everything they started; only the one
	-- command goes to the background (no "cd &&" list), or a subshell would hold the output and the call never returns
	set pgid to (do shell script "export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH; cd " & quoted form of root & ¬
		" || exit 1; /usr/bin/perl -e 'setpgrp(0,0); exec @ARGV' scripts/start.sh > " & quoted form of logFile & " 2>&1 < /dev/null & echo $!") as integer

	repeat 20 times
		if bridgeStatus() is not "" then exit repeat
		if not bridgeAlive() then exit repeat
		delay 0.25
	end repeat
	if not bridgeAlive() then
		set lastLines to do shell script "tail -n 4 " & quoted form of logFile
		display alert "Ableton Mixing Station could not start" message lastLines
		set pgid to 0
		quit
		return
	end if
	display notification "Open localhost:8810 on the tablet." with title "Mixing Station is running"
end run

on reopen
	set s to bridgeStatus()
	if s is "" then
		display notification "The bridge is not answering yet." with title "Mixing Station"
		return
	end if
	set {liveOn, tablets} to words of s
	if liveOn is "true" then
		set liveText to "Live connected"
	else
		set liveText to "Waiting for Live"
	end if
	if tablets is "0" then
		set tabletText to "no tablet"
	else if tablets is "1" then
		set tabletText to "1 tablet"
	else
		set tabletText to tablets & " tablets"
	end if
	display notification liveText & " · " & tabletText with title "Mixing Station is running"
end reopen

on idle
	if pgid is not 0 and not bridgeAlive() then
		set pgid to 0
		display notification "See ~/Library/Logs/Ableton Mixing Station.log" with title "Mixing Station stopped"
		quit
	end if
	return 5
end idle

on quit
	if pgid is not 0 then
		do shell script "kill -TERM -" & pgid & " 2>/dev/null; sleep 0.5; kill -KILL -" & pgid & " 2>/dev/null; true"
		set pgid to 0
	end if
	continue quit
end quit

on bridgeAlive()
	try
		do shell script "kill -0 " & pgid
		return true
	on error
		return false
	end try
end bridgeAlive

-- "true 1": Live connected, one tablet; empty while the bridge does not answer
on bridgeStatus()
	return do shell script "s=$(/usr/bin/curl -s -m 1 http://localhost:8810/status) || exit 0; " & ¬
		"echo \"$s\" | /usr/bin/sed -E 's/.*\"live\":(true|false).*\"tablets\":([0-9]+).*/\\1 \\2/'"
end bridgeStatus

/**
 * Contextual help copy. Keys match data-help attributes (see docs/UI_CONTEXTUAL_HELP.md).
 * Text explains features, never a specific song, user or code.
 */
window.StomperHelpCatalog = {
  pages: {
    player: {
      title: 'Stomper',
      body: 'Play along with a YouTube song: the chord strip and beat grid follow the music, with synced lyrics underneath. Open the Song Library (jukebox) to pick a song. You can use everything without an account; connect to keep favourites.'
    }
  },
  topics: {
    // ------------------------------------------------------------ header, footer, shared dialog chrome
    'chrome.library': {
      title: 'Song Library',
      body: 'Opens the list of songs in Stomper. Pick one to load it, or use + inside to add a new song from a YouTube link.'
    },
    'chrome.nowTitle': {
      title: 'Now playing',
      body: 'The title and artist of the loaded song. A song that has not been analysed yet shows “Not analysed yet”.'
    },
    'chrome.account': {
      title: 'Your account',
      body: 'As a guest, this opens Connect so you can sign in with your nickname and password. Once signed in (the icon turns amber), it opens your account: switch account, sign out, and for admins, invites and users.'
    },
    'chrome.cancel': {
      title: 'Cancel',
      body: 'Closes this window without doing anything.'
    },
    'chrome.close': {
      title: 'Close',
      body: 'Closes this window without changing anything. Tapping the dimmed area outside it does the same.'
    },
    'chrome.footer': {
      title: 'Credits',
      body: 'Who made Stomper. Tap the JP logo to watch it come apart into a J and a P and fold back together.'
    },

    // ------------------------------------------------------------ player
    'player.video': {
      title: 'Video',
      body: 'The YouTube video that drives everything else. Play, pause and seek here or with the chord strip and beat grid; the chords and lyrics follow its clock.'
    },
    'player.adNote': {
      title: 'Ad playing',
      body: 'YouTube is showing an ad. Chords and lyrics wait, and pick up when the song itself starts.'
    },
    'player.strip': {
      title: 'Chord strip',
      body: 'The current chord in the middle, with the previous and next either side, and a fingering diagram for each. Tap the strip to pause; the play button then shows over the lyrics. While paused, tap a chord to see other ways to play it.'
    },
    'player.chordShapes': {
      title: 'Other chord shapes',
      body: 'Other ways to play the chord you tapped, from the open position up the neck. The one the chord strip uses comes first, highlighted; a number beside a diagram is the fret it starts at. Swipe sideways to see them all, and tap to go back to the chord strip. Closes when the song plays again.'
    },
    'player.prevSong': {
      title: 'Previous song',
      body: 'Goes back to the song you played before this one. Shown beside the play button while paused, once you have played more than one song since opening Stomper.'
    },
    'player.nextSong': {
      title: 'Next song',
      body: 'Goes forward again to the song you went back from. Shown beside the play button while paused, after you have used the previous arrow.'
    },
    'player.lyrics': {
      title: 'Synced lyrics',
      body: 'The current line, with the one before and after. Words light up as they are sung when timing is available. A line too long for the screen slides across during the second half of its time, so you can read the end. Tap the lyrics to pause or play. Lyrics are looked up live each time a song loads.'
    },
    'player.lyricsEarlier': {
      title: 'Lyrics earlier',
      body: 'Shows the lyrics a quarter of a second sooner, if they lag behind the singing. The setting is saved for this song on this device.'
    },
    'player.lyricsLater': {
      title: 'Lyrics later',
      body: 'Shows the lyrics a quarter of a second later, if they run ahead of the singing. The setting is saved for this song on this device.'
    },
    'player.capo': {
      title: 'Capo',
      body: 'The fret your capo is on. Chord names and diagrams are rewritten as the shapes you play with the capo there. Saved for this song on this device.'
    },
    'player.capoDown': {
      title: 'Capo down',
      body: 'Moves the capo one fret lower (down to none) and redraws the chord shapes.'
    },
    'player.capoUp': {
      title: 'Capo up',
      body: 'Moves the capo one fret higher and redraws the chord shapes.'
    },
    'player.bestCapo': {
      title: 'Suggested capo',
      body: 'The capo fret that gives the easiest chord shapes for this song (0 means no capo). Tap it to use that fret. It is greyed out when you are already there.'
    },
    'player.tap': {
      title: 'Fix the beat',
      body: 'If the tempo, time signature or bar lines look wrong, tap along to help the analyser. Opens a panel where you tap the beat and pick the time signature while the song plays; Send queues the song to be analysed again with your taps. Needs you to be logged in. Tap again to close the panel.'
    },
    'player.tapPanel': {
      title: 'Fix the beat (experimental)',
      body: 'Only needed for the rare song where the analyser gets the beat or the bars wrong. Play the song and tap along for at least 8 bars, then Send. The analyser uses your taps to choose the right speed and where the bars start; it still places the exact beats from the audio, so small timing slips do not matter.'
    },
    'player.tapSig': {
      title: 'Time signature',
      body: 'Pick the time signature of the part that is playing. If it changes during the song, pick the new one where it changes (a few seconds late is fine). In 6/8 and 12/8 the beat you count is the dotted quarter: two beats a bar in 6/8, four in 12/8.'
    },
    'player.tapRead': {
      title: 'Your taps and the analyser',
      body: 'The first line is what your taps say: tempo, beats from one 1 to the next (and the time signature that fits), and how steady you are. The second is what the analyser has for the part playing now, with a ? where it was unsure. Taps alone cannot tell 6/8 from 2/4, or 4/4 from 12/8, so pick the time signature too. If you go back and tap a part again, your new taps replace the old ones there.'
    },
    'player.tapOne': {
      title: '1',
      body: 'Tap this instead of Beat on the first beat of each bar. It counts as a beat too, and tells the analyser where the bars start.'
    },
    'player.tapBeat': {
      title: 'Beat',
      body: 'Tap on every beat you count, as if tapping your foot. Use 1 instead for the first beat of each bar.'
    },
    'player.tapClear': {
      title: 'Clear',
      body: 'Start again. Without Clear, each Send adds to the taps already sent for this song (newer taps win where they overlap), so you can tap different parts at different times. After Clear, your next Send replaces all earlier taps for this song, from anyone.'
    },
    'player.tapSend': {
      title: 'Send',
      body: 'Sends your taps. The song is queued for the analyser, which runs again with them; reload the song later to see the result. Needs at least 6 taps or a time signature.'
    },
    'player.loop': {
      title: 'Loop',
      body: 'Repeats a section for practice. Tap Loop, then tap the first and last beats in the grid; playback jumps back to the start each time it reaches the end. Tap Loop again, or a beat outside the loop, to stop.'
    },
    'player.simplify': {
      title: 'Simplify chords',
      body: 'When on, extended chords are reduced to basic shapes (for example a seventh or suspended chord becomes the plain major or minor). Turn it off to see the full chord names.'
    },
    'player.favourite': {
      title: 'Favourite',
      body: 'Stars the loaded song for your account, so you can show only favourites in the Song Library. You need to be connected; favourites follow you to any device.'
    },
    'player.meta': {
      title: 'Song details',
      body: 'Artist, title, tempo in beats per minute and time signature, from the analysis. When they change during the song, this shows those of the part playing. A ? after the tempo or time signature means the analysis was unsure: it may be double or half speed, or 6/8 rather than 4/4. Songs that have not been analysed say so here.'
    },
    'player.notAnalysed': {
      title: 'Not analysed yet',
      body: 'Stomper has the video but has not worked out its chords and beats yet. Lyrics still play. Once a connected user queues the song, the analyzer adds the chords next time it runs; check back later.'
    },
    'player.queue': {
      title: 'Queue for chords',
      body: 'Adds this song to the analyzer\'s queue. Its chords and beats appear once the analyzer has run; the song stays in the Song Library, marked "chords pending", until then.'
    },
    'player.grid': {
      title: 'Beat grid',
      body: 'Every beat of the song, one bar per block, with the chord written where it changes. The current beat is highlighted and the grid scrolls with the music. Tap a beat to jump there.'
    },

    // ------------------------------------------------------------ Song Library and Add New Song
    'library.add': {
      title: 'Add New Song',
      body: 'Opens a box where you paste a YouTube link or search YouTube. The song plays straight away with lyrics. If you are connected, a pasted link (or the + next to a search result) also queues it for the analyzer, and chords appear once it has run.'
    },
    'library.sort': {
      title: 'Sort order',
      body: 'Switches between sorting by title and grouping by artist. Your choice is remembered on this device.'
    },
    'library.filter': {
      title: 'Filter',
      body: 'Shows a search box so you can narrow the list by title or artist. Tap again to clear and hide it.'
    },
    'library.filterInput': {
      title: 'Filter text',
      body: 'Type part of a title or artist. The list updates as you type.'
    },
    'library.favsOnly': {
      title: 'Favourites only',
      body: 'Shows only the songs you have starred. You need to be connected. The full list comes back each time you open the library.'
    },
    'library.song': {
      title: 'Song list',
      body: 'Tap a song to load it into the player. The song you are on is marked with an amber edge. Songs marked "chords pending" are waiting for the analyzer; they play with lyrics until then.'
    },
    'add.link': {
      title: 'YouTube link',
      body: 'Paste a link to the video (a normal, short youtu.be, Shorts or YouTube Music link all work), or just the 11-character video id. On Android, with Stomper installed, you can also use Share → Stomper in the YouTube or YouTube Music app.'
    },
    'add.search': {
      title: 'Search YouTube',
      body: 'Type a song name, artist or both, then tap Search. Only music videos that can play in Stomper are listed, with songs Stomper already has and audio-only "Topic" tracks first.'
    },
    'add.results': {
      title: 'Search results',
      body: 'Tap a song to play it with lyrics. ✓ means Stomper already has its chords; the clock means it is queued for the analyzer.'
    },
    'add.queued': {
      title: 'Queued for chords',
      body: 'This song is waiting for the analyzer to work out its chords and beat. Nothing is running on your phone: you can play it with lyrics now and check back later for chords.'
    },
    'add.queue': {
      title: 'Add to Stomper',
      body: 'Queues the song for the analyzer, so it gets chords and appears in the Song Library. You need to be connected. The box stays open so you can add more.'
    },
    'add.go': {
      title: 'Go',
      body: 'Loads the video into the player. If it is new to Stomper, you can play it with lyrics straight away; if you are connected, it is queued for chords too.'
    },

    // ------------------------------------------------------------ Connect, Register, Reset
    'connect.handle': {
      title: 'Nickname',
      body: 'The short name you registered with. It is not case sensitive.'
    },
    'connect.password': {
      title: 'Password',
      body: 'The password for your nickname. The same nickname and password work on any device.'
    },
    'connect.submit': {
      title: 'Connect',
      body: 'Signs you in on this device. You stay connected until you sign out.'
    },
    'connect.toRegister': {
      title: 'Register',
      body: 'For new users. You need a one-time invite code from an admin; then you choose your nickname and password. An invite link fills in the code for you.'
    },
    'connect.toReset': {
      title: 'Forgot password',
      body: 'Passwords can’t be recovered. Ask an admin for a one-time reset code, then use it here to set a new password.'
    },
    'register.code': {
      title: 'Invite code',
      body: 'The one-time code an admin gave you. An invite link fills it in. It works once and expires; ask for a new one if it has run out.'
    },
    'register.handle': {
      title: 'Choose a nickname',
      body: '3 to 20 letters or digits, no spaces. This is how you sign in, and how admins see you.'
    },
    'register.password': {
      title: 'Choose a password',
      body: 'At least 8 characters. Type it twice so a typing slip doesn’t lock you out.'
    },
    'register.submit': {
      title: 'Register',
      body: 'Creates your account, uses up the invite code and signs you in.'
    },
    'reset.handle': {
      title: 'Nickname',
      body: 'The nickname whose password you are resetting. It must match the one the reset code was issued for. A reset link fills it in.'
    },
    'reset.code': {
      title: 'Reset code',
      body: 'The one-time code an admin issued for your nickname. A reset link fills it in. It works once and expires.'
    },
    'reset.password': {
      title: 'New password',
      body: 'At least 8 characters. It replaces your old password on every device.'
    },
    'reset.submit': {
      title: 'Update password',
      body: 'Saves the new password, uses up the reset code and connects you. Your other devices are signed out.'
    },

    // ------------------------------------------------------------ Account panel and admin
    'account.who': {
      title: 'Signed in as',
      body: 'The nickname you are connected with, and whether the account is a User or an Admin.'
    },
    'account.switch': {
      title: 'Switch account',
      body: 'Opens Connect so you can sign in with a different nickname on this device.'
    },
    'account.signOut': {
      title: 'Sign out',
      body: 'Disconnects this device. You can keep using the player as a guest; favourites need you to connect again.'
    },
    'admin.inviteLabel': {
      title: 'Who it’s for',
      body: 'An optional note so you can tell unused invites apart later. The person registering never sees it.'
    },
    'admin.inviteType': {
      title: 'Account type',
      body: 'User accounts can keep favourites. Admin accounts can also issue invites and reset codes, and change other accounts’ type.'
    },
    'admin.issue': {
      title: 'Issue code',
      body: 'Creates a one-time invite code and shows it once, with a message and link to send the person so they can register. It expires after 30 days if unused.'
    },
    'code.box': {
      title: 'The code',
      body: 'The new one-time code, large enough to read aloud. It is shown only now: if it is lost, revoke it and make a new one.'
    },
    'code.share': {
      title: 'Share',
      body: 'Sends one message with everything the person needs: the link, the code, what to do and when it expires. Where there is no share menu, this copies the message to paste into a text or email.'
    },
    'code.copy': {
      title: 'Copy code',
      body: 'Copies just the code, for when the person types it into the form themselves.'
    },
    'code.link': {
      title: 'Link',
      body: 'Opening this link opens Stomper with the form filled in: Register with the invite code, or Reset password with the nickname and reset code.'
    },
    'code.copyLink': {
      title: 'Copy link',
      body: 'Copies just the link.'
    },
    'code.done': {
      title: 'Done',
      body: 'Closes this window. The code stays listed under Unused codes until it is used, revoked or expires, but it is not shown again.'
    },
    'admin.resetConfirm': {
      title: 'Make reset code',
      body: 'Makes a one-time reset code for that account, valid for 24 hours, and shows it with a message and link to send them.'
    },
    'admin.queue': {
      title: 'Queued songs',
      body: 'Songs users have queued for chords, oldest first. Running analyzer\\analyze.bat on the PC works through them all. A song the analyzer could not process stays here, marked failed, with the reason.'
    },
    'admin.queueRetry': {
      title: 'Retry',
      body: 'Puts a failed song back in the queue, so the analyzer tries it again next time it runs.'
    },
    'admin.queueRemove': {
      title: 'Remove',
      body: 'Takes the song out of the queue. It can still be played with lyrics, and anyone connected can queue it again.'
    },
    'admin.invites': {
      title: 'Unused codes',
      body: 'Invite and reset codes that have been issued but not used yet, with when each expires.'
    },
    'admin.revoke': {
      title: 'Revoke',
      body: 'Cancels that code straight away so it can no longer be used.'
    },
    'admin.users': {
      title: 'Users',
      body: 'Every account, with when it last connected. Change an account’s type, or issue a reset code if someone has forgotten their password.'
    },
    'admin.userType': {
      title: 'Account type',
      body: 'Switches the account between User and Admin. The change applies straight away. You can’t change your own type.'
    },
    'admin.resetCode': {
      title: 'Reset code',
      body: 'Makes a one-time code that lets that person set a new password, after asking you first. You send them a message with a link that opens Reset password filled in. Send it privately.'
    },

    // ------------------------------------------------------------ feedback reports (report button and Reports)
    'chrome.feedback': {
      title: 'Report a bug or idea',
      body: 'Sends a report about what is on screen: it takes a screenshot and notes the song, the open window and what is filled in (never passwords), then lets you describe the bug or idea before sending.'
    },
    'feedback.kind': {
      title: 'Bug or idea',
      body: 'Bug: something went wrong or looks wrong. Idea: something you would like Stomper to do.'
    },
    'feedback.description': {
      title: 'Description',
      body: 'Say what you did, what happened and what you expected. For an idea, say what you would like and why.'
    },
    'feedback.screenshot': {
      title: 'Screenshot',
      body: 'A picture of the screen at the moment you tapped the report button. Tap it to see it larger, or untick it to leave it out.'
    },
    'feedback.attach': {
      title: 'Attach a picture',
      body: 'Adds a picture from your device, such as a screenshot you took earlier. Up to three pictures in all, each shrunk before sending.'
    },
    'feedback.includeText': {
      title: 'Text on the page',
      body: 'Sends the words on screen with the report, which helps find the problem. Untick it to leave them out.'
    },
    'feedback.includeFields': {
      title: 'What’s filled in',
      body: 'Sends what is typed or chosen in the boxes on screen (never passwords). Untick it to leave it out.'
    },
    'feedback.details': {
      title: 'Details sent with it',
      body: 'The address, open window, app version and device sent with every report.'
    },
    'feedback.mark': {
      title: 'Draw on the picture',
      body: 'Tap a picture to draw on it: circle or underline what you mean, so it is clear which part of the screen the report is about. Undo takes back the last line, Clear all of them, Done keeps them.'
    },
    'feedback.send': {
      title: 'Send report',
      body: 'Sends the report. You can follow it under Reports in your account.'
    },
    'feedback.yourReports': {
      title: 'Your reports',
      body: 'Opens Reports, where you can see what you have sent and any reply.'
    },
    'account.reports': {
      title: 'Reports',
      body: 'Opens the bug and idea reports sent with the report button, with their status and replies.'
    },
    'reports.filter': {
      title: 'Show reports',
      body: 'Shows only the reports with that status. The numbers count each status.'
    },
    'reports.mine': {
      title: 'Only mine',
      body: 'Shows only the reports you sent yourself.'
    },
    'reports.list': {
      title: 'Reports',
      body: 'Newest first. Tap a report to see what was sent and any reply.'
    },
    'reports.more': {
      title: 'Show older',
      body: 'Loads the next, older reports.'
    },
    'reports.status': {
      title: 'Kind and status',
      body: 'New: not looked at yet. Planned: in the plan of work. Done: fixed or built. Declined: not going ahead. Duplicate: the same as another report.'
    },
    'reports.images': {
      title: 'Pictures',
      body: 'The screenshot and pictures sent with the report. Tap one to open it full size.'
    },
    'reports.openPage': {
      title: 'Open this page',
      body: 'Goes to where the report was made, with the same song loaded.'
    },
    'reports.captured': {
      title: 'What was captured',
      body: 'Everything sent with the report: what was filled in, the device and window details, and the text on the page.'
    },
    'reports.setStatus': {
      title: 'Status',
      body: 'Where the report stands. The reporter sees it in their list.'
    },
    'reports.duplicateOf': {
      title: 'Duplicate of',
      body: 'The id of the report this one repeats. Needed when the status is Duplicate.'
    },
    'reports.reply': {
      title: 'Reply to the reporter',
      body: 'A plain-language note the reporter sees with their report.'
    },
    'reports.plan': {
      title: 'Plan item or fix',
      body: 'Where the work is planned or which change fixed it. Filled in when the reports are reviewed.'
    },
    'reports.save': {
      title: 'Save',
      body: 'Saves your changes to the report (kind, description, pictures) and, for admins, the status and the reply, then closes it and goes back to the Reports list.'
    },
    'reports.edit': {
      title: 'Bug or Idea, and the description',
      body: 'Correct the description or switch the report between Bug and Idea, then tap Save. You can change your own report while it is still new; admins can change any report.'
    },
    'reports.pens': {
      title: 'Yellow and red pens',
      body: 'Tap a pen to draw on this picture in that colour and show what the report is about. The marks go into the stored picture when you tap Save; Cancel leaves it as it was.'
    },
    'reports.attach': {
      title: 'Attach a picture',
      body: 'Adds a picture to the report, such as a screenshot taken with your phone. Up to three pictures in all; each is shrunk to about 100 KB. It is kept when you tap Save.'
    },
    'reports.delete': {
      title: 'Delete report',
      body: 'Deletes the report and its pictures. Tap twice to confirm. Reporters can delete their own reports only while they are new.'
    }
  }
};

# Usage: scid game_server.tcl <codec> <database-without-extension>
# Reads one game number per line on stdin and answers with the game's full
# PGN (comments and variations included) followed by a line "%%END".
lassign $argv codec path
if {[catch {sc_base open $codec $path} base]} {
    puts "%%FAIL $base"
    flush stdout
    exit 1
}
fconfigure stdout -buffering full -translation lf
puts "%%READY [sc_base numGames $base]"
flush stdout
while {[gets stdin line] >= 0} {
    set i [string trim $line]
    if {![string is integer -strict $i]} {
        puts "%%ERR bad game number"
    } elseif {[catch {sc_game load $i} err]} {
        puts "%%ERR $err"
    } else {
        puts [sc_game pgn -tags 1 -comments 1 -var 1 -width 80]
    }
    puts "%%END"
    flush stdout
}
exit 0

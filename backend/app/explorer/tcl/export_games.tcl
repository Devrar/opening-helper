# Usage: scid export_games.tcl <codec> <database-without-extension> <first> <last>
# Streams games first..last (1-based, inclusive; last=0 means "to the end")
# to stdout as PGN, each preceded by a "%%GAME <number>" marker line.
# Comments and variations are omitted; moves are on a single line.
lassign $argv codec path first last
if {[catch {sc_base open $codec $path} base]} {
    puts stderr "could not open database: $base"
    exit 1
}
set n [sc_base numGames $base]
if {$last == 0 || $last > $n} { set last $n }
fconfigure stdout -buffering full -translation lf
puts "%%COUNT $n"
for {set i $first} {$i <= $last} {incr i} {
    if {[catch {sc_game load $i}]} { continue }
    puts "%%GAME $i"
    if {[catch {puts [sc_game pgn -tags 1 -comments 0 -var 0 -width 1000000]}]} { exit 0 }
}
flush stdout
exit 0
